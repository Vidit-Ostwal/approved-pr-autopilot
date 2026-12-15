import { execFile } from 'node:child_process';

/**
 * Thin wrapper around the `gh` CLI. Auth comes from `gh auth` (your keyring token), so no secrets live in this repo.
 */
function run(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message).toString().trim();
        return reject(new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${msg}`));
      }
      resolve(stdout.toString());
    });
    child.stdin.end(input ?? '');
  });
}

export async function graphql(query, variables = {}) {
  const out = await run(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables }));
  const body = JSON.parse(out);
  if (body.errors?.length && !body.data) {
    throw new Error(`GraphQL: ${body.errors.map((e) => e.message).join('; ')}`);
  }
  if (body.errors?.length) console.warn(`GraphQL partial errors: ${body.errors.map((e) => e.message).join('; ')}`);
  return body.data;
}

export async function rest(method, path) {
  const out = await run(['api', '--method', method, path]);
  return out.trim() ? JSON.parse(out) : null;
}
