// For whoever runs the server: gives someone a new recovery code when they have lost both
// their password and their code. They then use "Forgot password?" on the login screen.
//
//   1. Stop Common Ground (it keeps accounts in memory and would overwrite this change)
//   2. npm run recovery-code -- person@example.com
//   3. Start it again
const path = require('node:path');
const { AuthStore } = require('../lib/auth');

async function main() {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Usage: npm run recovery-code -- person@example.com');
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
  const auth = new AuthStore(dataDir);
  await auth.init();
  const account = auth.state.accounts.find((a) => a.email === email);
  if (!account) throw new Error(`No account uses ${email}`);
  const code = await auth.issueRecoveryCode(account.id);
  console.log(`Recovery code for ${email}: ${code}\nIt works once. Start Common Ground, then choose "Forgot password?" on the login screen.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
