import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root = fileURLToPath(new URL('../', import.meta.url));
const file = path.join(root, '.env');
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2];
  }
}
const jars = [
  path.join(root, 'backend/target/bill-flow-build/hearth-pos-1.0.0-exec.jar'),
  path.join(root, 'backend/target/bill-flow-build/hearth-pos-1.0.0.jar'),
  path.join(root, '.local/backend-ready-bell-staging-20261202/target/hearth-pos-1.0.0.jar'),
  path.join(root, '.local/backend-kot-ready-staging-20261202/target/hearth-pos-1.0.0.jar'),
  path.join(root, '.local/backend-inventory-receive-fix/target/hearth-pos-1.0.0.jar'),
  path.join(root, '.local/backend-branch-build/target/hearth-pos-1.0.0.jar'),
  path.join(root, '.local/backend-feature-build/target/hearth-pos-1.0.0.jar'),
  path.join(root, 'backend/target/hearth-pos-1.0.0.jar'),
  path.join(root, 'backend/target/branch-email-verify/hearth-pos-1.0.0-local.jar'),
].filter(candidate => fs.existsSync(candidate)).sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);
const jar = jars[0];
if (!jar) throw new Error('Build the backend first: Maven -f backend/pom.xml clean package');
const child = spawn('java', ['-jar', jar], { cwd: root, env: process.env, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
