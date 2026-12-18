import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { InviteDto, UserDto } from '@dota-bingo/shared';
import { isUniqueViolation, tx, type Db } from '../db';
import { AppError, badRequest, conflict, unauthorized } from '../errors';
import type { Ctx } from './context';

interface UserRow {
  id: string;
  username: string;
  email: string;
  password_hash: string;
  is_admin: boolean;
}

const toDto = (u: UserRow): UserDto => ({ id: u.id, username: u.username, email: u.email, isAdmin: u.is_admin });
const hashCode = (code: string) => createHash('sha256').update(code.trim()).digest('hex');
const INVITE_DAYS = 14;

export async function getUser(db: Db, id: string): Promise<UserDto | null> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ? toDto(rows[0]) : null;
}

/** Returns the plain code once; only its hash is stored. */
export async function createInvite(db: Db, opts: { note: string | null; createdBy: string | null; grantsAdmin?: boolean }) {
  const code = randomBytes(18).toString('base64url');
  const { rows } = await db.query<{ id: string; expires_at: Date }>(
    `INSERT INTO host_invites (code_hash, note, grants_admin, created_by, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5)) RETURNING id, expires_at`,
    [hashCode(code), opts.note, opts.grantsAdmin ?? false, opts.createdBy, INVITE_DAYS],
  );
  return { id: rows[0]!.id, code, expiresAt: rows[0]!.expires_at.toISOString() };
}

export async function listInvites(db: Db): Promise<InviteDto[]> {
  const { rows } = await db.query<{ id: string; note: string | null; created_at: Date; expires_at: Date; used_by: string | null }>(
    `SELECT i.id, i.note, i.created_at, i.expires_at, u.username AS used_by
     FROM host_invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC LIMIT 200`,
  );
  return rows.map((r) => ({
    id: r.id,
    note: r.note,
    createdAt: r.created_at.toISOString(),
    expiresAt: r.expires_at.toISOString(),
    usedBy: r.used_by,
  }));
}

export async function checkInvite(db: Db, code: string): Promise<boolean> {
  const { rows } = await db.query('SELECT 1 FROM host_invites WHERE code_hash = $1 AND used_by IS NULL AND expires_at > now()', [hashCode(code)]);
  return rows.length > 0;
}

export async function register(ctx: Ctx, input: { inviteCode: string; username: string; email: string; password: string }): Promise<UserDto> {
  const passwordHash = await bcrypt.hash(input.password, ctx.config.bcryptRounds);
  try {
    return await tx(ctx.pool, async (client) => {
      // The row lock makes a single-use invite single-use under concurrent registrations.
      const invite = await client.query<{ id: string; grants_admin: boolean }>(
        'SELECT id, grants_admin FROM host_invites WHERE code_hash = $1 AND used_by IS NULL AND expires_at > now() FOR UPDATE',
        [hashCode(input.inviteCode)],
      );
      if (!invite.rows[0]) throw new AppError(403, 'invalid_invite', 'This invite is not valid any more. Ask for a new one.');
      const { rows } = await client.query<UserRow>(
        'INSERT INTO users (username, email, password_hash, is_admin) VALUES ($1, $2, $3, $4) RETURNING *',
        [input.username, input.email, passwordHash, invite.rows[0].grants_admin],
      );
      await client.query('UPDATE host_invites SET used_by = $1, used_at = now() WHERE id = $2', [rows[0]!.id, invite.rows[0].id]);
      return toDto(rows[0]!);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'users_username_key')) throw conflict('username_taken', 'That username is taken');
    if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_taken', 'An account with that email already exists');
    throw err;
  }
}

// Compared against when the email is unknown, so both paths cost one bcrypt run.
let dummyHash: Promise<string> | undefined;

export async function login(ctx: Ctx, input: { email: string; password: string }): Promise<UserDto> {
  const { rows } = await ctx.pool.query<UserRow>('SELECT * FROM users WHERE lower(email) = $1', [input.email]);
  const user = rows[0];
  dummyHash ??= bcrypt.hash('not-a-real-password', ctx.config.bcryptRounds);
  // bcrypt reads only the first 72 bytes; longer input can never be a valid password here.
  const tooLong = Buffer.byteLength(input.password) > 72;
  const ok = await bcrypt.compare(tooLong ? '' : input.password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok || tooLong) throw unauthorized('Wrong email or password');
  return toDto(user);
}

export async function changePassword(ctx: Ctx, userId: string, input: { currentPassword: string; newPassword: string }, keepSessionHash: string) {
  const { rows } = await ctx.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
  if (!rows[0] || !(await bcrypt.compare(input.currentPassword, rows[0].password_hash))) {
    throw badRequest('Your current password is wrong', { currentPassword: 'Wrong password' });
  }
  const passwordHash = await bcrypt.hash(input.newPassword, ctx.config.bcryptRounds);
  await tx(ctx.pool, async (client) => {
    await client.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [passwordHash, userId]);
    // Sign out every other device.
    await client.query(`DELETE FROM sessions WHERE session_data ->> 'userId' = $1 AND id <> $2`, [userId, keepSessionHash]);
  });
}
