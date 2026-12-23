/**
 * Publish the current committed tree through GitHub's Git Data API.
 * Useful on networks where git smart-HTTP is unstable but api.github.com works.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const [owner, repo] = (process.env.GITHUB_REPOSITORY || '').split('/');
if (!owner || !repo) throw new Error('Set GITHUB_REPOSITORY=owner/repo');
if (!process.env.GH_TOKEN) throw new Error('Set GH_TOKEN');

const githubIp = process.env.GITHUB_API_IP || '140.82.112.6';
const agent = new https.Agent({
  keepAlive: true,
  maxSockets: 6,
  lookup(_hostname, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    if (options?.all) callback(null, [{ address: githubIp, family: 4 }]);
    else callback(null, githubIp, 4);
  },
});

function api(endpoint, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request(
      {
        hostname: 'api.github.com',
        servername: 'api.github.com',
        path: `/repos/${owner}/${repo}/${endpoint}`,
        method,
        agent,
        headers: {
          authorization: `Bearer ${process.env.GH_TOKEN}`,
          'user-agent': 'PublicInfoPlatformDeploy/1.0',
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`GitHub API ${res.statusCode}: ${text.slice(0, 300)}`));
          } else {
            resolve(text);
          }
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const tree = new Array(files.length);
let done = 0;
let cursor = 0;
async function worker() {
  while (cursor < files.length) {
    const index = cursor;
    cursor += 1;
    const file = files[index];
    const buffer = fs.readFileSync(file);
    const body = { content: buffer.toString('base64'), encoding: 'base64' };
    const out = await api('git/blobs', { method: 'POST', body });
    const sha = JSON.parse(out).sha;
    tree[index] = { path: file.split(path.sep).join('/'), mode: '100644', type: 'blob', sha };
    done += 1;
    if (done % 20 === 0 || done === files.length) console.log(`Uploaded ${done}/${files.length}`);
  }
}
await Promise.all(Array.from({ length: 6 }, () => worker()));

const treeOut = JSON.parse(await api('git/trees', { method: 'POST', body: { tree } }));
const commitMessage = execFileSync('git', ['log', '-1', '--pretty=%B'], { encoding: 'utf8' }).trim();
const commitOut = JSON.parse(
  await api('git/commits', {
    method: 'POST',
    body: { message: commitMessage || 'Initial commit', tree: treeOut.sha, parents: [] },
  }),
);

let refExists = true;
try {
  await api('git/ref/heads/main');
} catch {
  refExists = false;
}
if (refExists) {
  await api('git/refs/heads/main', { method: 'PATCH', body: { sha: commitOut.sha, force: true } });
} else {
  await api('git/refs', { method: 'POST', body: { ref: 'refs/heads/main', sha: commitOut.sha } });
}

const tmp = path.join(os.tmpdir(), 'github-publish-result.json');
fs.writeFileSync(tmp, JSON.stringify({ commit: commitOut.sha, tree: treeOut.sha, files: files.length }, null, 2));
agent.destroy();
console.log(`Published ${files.length} files; commit ${commitOut.sha}`);
