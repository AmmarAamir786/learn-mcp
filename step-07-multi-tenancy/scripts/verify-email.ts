// Marks one person's email address as verified in the live sign-in database.
// Use it with: npm run verify-email:live -- <email>
//
// Why this exists: an invitation can only be accepted by someone whose verified email matches it
// (see TENANCY.md). This server sends no email yet, so nobody can verify their address by clicking
// a link. For testing, the server's owner does it by hand, from their own computer, with this script.
import { execFileSync } from "node:child_process";

const email = process.argv[2] ?? "";
// Only plain addresses, because the address goes into the SQL text (d1 execute has no parameters).
if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) throw new Error("Give one plain email address, such as ammar-b@example.com");
const command = `--command=UPDATE user SET emailVerified = 1 WHERE email = '${email.toLowerCase()}'`;
// On Windows, npx runs through the shell, which splits on spaces unless the argument is quoted.
const windows = process.platform === "win32";
execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", windows ? `"${command}"` : command], { stdio: "inherit", shell: windows });
