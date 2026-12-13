/**
 * Manage Signals accounts from your own terminal. Passwords are typed here (hidden), never sent anywhere but the
 * database, and stored only as scrypt hashes.
 *
 *   npm run signals:user -- add you@example.com "Tony" --admin
 *   npm run signals:user -- add friend@example.com "Sam"
 *   npm run signals:user -- password you@example.com
 *   npm run signals:user -- list
 *   npm run signals:user -- remove friend@example.com
 *
 * Needs DATABASE_URL in .env.local (copy it from the Neon console: Vercel → Storage → neon-yellow-planet → Open in Neon).
 */
import { readFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

if (!process.env.DATABASE_URL && existsSync(".env.local")) {
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^\s*DATABASE_URL\s*=\s*"?([^"\s]+)"?\s*$/.exec(line);
    if (m) process.env.DATABASE_URL = m[1];
  }
}

const { db } = await import("../src/lib/signals/db.ts");
const { hashPassword } = await import("../src/lib/signals/crypto.ts");

function askHidden(question: string): Promise<string> {
  let muted = false;
  const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); process.stdout.write("\n"); resolve(answer); });
    muted = true;
  });
}

async function newPassword(): Promise<string> {
  for (;;) {
    const a = await askHidden("New password (12+ characters): ");
    if (a.length < 12) { console.log("Too short."); continue; }
    if ((await askHidden("Again: ")) === a) return a;
    console.log("They didn't match.");
  }
}

const [cmd, emailRaw, name] = process.argv.slice(2);
const email = emailRaw?.trim().toLowerCase();
const sql = await db();

if (cmd === "add" && email && name) {
  const hash = await hashPassword(await newPassword());
  await sql`insert into sig_users (email, name, pw_hash, is_admin) values (${email}, ${name}, ${hash}, ${process.argv.includes("--admin")})`;
  console.log(`Added ${name} <${email}>.`);
} else if (cmd === "password" && email) {
  const hash = await hashPassword(await newPassword());
  const rows = await sql`update sig_users set pw_hash = ${hash} where email = ${email} returning id`;
  if (rows.length) await sql`delete from sig_sessions where user_id = ${rows[0].id}`;
  console.log(rows.length ? "Password changed; that account is signed out everywhere." : "No such account.");
} else if (cmd === "list") {
  const rows = await sql`select email, name, is_admin, telegram_chat_id is not null as telegram, created from sig_users order by id`;
  console.table(rows);
} else if (cmd === "remove" && email) {
  const rows = await sql`delete from sig_users where email = ${email} returning id`;
  console.log(rows.length ? `Removed ${email}.` : "No such account.");
} else {
  console.log('Usage: npm run signals:user -- add <email> "<name>" [--admin] | password <email> | list | remove <email>');
  process.exit(1);
}
