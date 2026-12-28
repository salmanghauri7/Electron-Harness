// GitLab PR (merge request) provider. Stub: the interface is wired so
// /eh:pr-fix can route here based on config.pr_provider, but the fetch is
// not implemented. Contributions welcome.
export const name = 'gitlab';

export function fetchPr() {
  throw new Error('pr_provider "gitlab" is not implemented yet. Open an issue at https://github.com/salmanghauri7/Electron-Harness/issues if you need it; PRs welcome.');
}
