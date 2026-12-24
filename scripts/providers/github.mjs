// GitHub PR provider. Uses the `gh` CLI (any host, GitHub.com or Enterprise).
import { execFileSync } from 'node:child_process';

function gh(root, args) {
  try {
    return execFileSync('gh', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('gh (GitHub CLI) not found. Install it from https://cli.github.com and run `gh auth login`.');
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(err.stderr || err.message).toString().trim().split(/\r?\n/).slice(0, 3).join(' ')}`);
  }
}

const THREADS = `query($owner:String!,$repo:String!,$n:Int!,$after:String){repository(owner:$owner,name:$repo){pullRequest(number:$n){
  reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{id isResolved isOutdated path line originalLine
    comments(first:50){nodes{databaseId author{login} body url createdAt}}}}
  reviews(last:100){nodes{databaseId author{__typename login} body state url submittedAt}}
  comments(last:100){nodes{databaseId author{__typename login} body url createdAt}}}}}`;

export const name = 'github';

export function fetchPr(root, number) {
  const pr = JSON.parse(gh(root, ['pr', 'view', String(number), '--json', 'number,title,url,state,isDraft,headRefName,headRefOid,baseRefName,author,commits']));
  const m = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(pr.url);
  if (!m) throw new Error(`can't read owner/repo from ${pr.url}`);
  const [, host, owner, repo] = m;
  const threads = [];
  let first = null;
  let after = null;
  do {
    const args = ['api', 'graphql', ...(host !== 'github.com' ? ['--hostname', host] : []), '-f', `query=${THREADS}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `n=${pr.number}`, ...(after ? ['-f', `after=${after}`] : [])];
    const page = JSON.parse(gh(root, args)).data.repository.pullRequest;
    first ??= page;
    threads.push(...page.reviewThreads.nodes);
    after = page.reviewThreads.pageInfo.hasNextPage ? page.reviewThreads.pageInfo.endCursor : null;
  } while (after);
  return { pr, threads, reviews: first.reviews.nodes, conversation: first.comments.nodes };
}
