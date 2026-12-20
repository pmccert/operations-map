---
name: sync-operations-map
description: Sync this repository's `main` branch to the `pmccert/operations-map` mirror remote (git@github.com:pmccert/operations-map). Use when asked to sync, mirror, or push to the operations-map / pmccert remote.
---

# Sync to `pmccert/operations-map`

The `pmccert/operations-map` repository mirrors `main` from
`phargogh/pmccert-map-data-from-google-sheet`.  Only `main` is synced.
`gh-pages` is _not_ pushed because each repository's Pages workflows build it.

## Steps

1. Make sure the mirror remote exists and points to the requested repository.
   Add it if missing; if it exists with a different URL, stop and ask the user
   rather than changing it.

   ```sh
   expected_url=git@github.com:pmccert/operations-map
   actual_url=$(git remote get-url operations-map 2>/dev/null || true)
   if [ -z "$actual_url" ]; then
     git remote add operations-map "$expected_url"
   elif [ "$actual_url" != "$expected_url" ]; then
     printf 'operations-map points to %s, not %s; stopping.\n' \
       "$actual_url" "$expected_url"
     exit 1
   fi
   ```

2. Fetch both remotes so the comparison is current.

   ```sh
   git fetch origin main
   git fetch operations-map
   ```

3. Check whether the remote has a `main` branch, then show the user what will
   be pushed and confirm before pushing.  Stop on fetch or lookup errors rather
   than treating them as an initial push.

   ```sh
   remote_main=$(git ls-remote --heads operations-map refs/heads/main) || exit 1
   if [ -n "$remote_main" ]; then
     git --no-pager log --oneline operations-map/main..origin/main
     git --no-pager log --oneline origin/main..operations-map/main
   else
     printf 'operations-map has no main branch; this is the initial push.\n'
     git --no-pager log --oneline origin/main
   fi
   ```

   Explain which commits are missing on either side.  If `operations-map/main`
   has commits that `origin/main` lacks, do not push; ask the user how to
   proceed.

4. Push `origin/main` to the mirror's `main`.

   ```sh
   git push operations-map origin/main:refs/heads/main
   ```

## Rules

- Push from `origin/main`, not the local working branch, so unmerged work never
  reaches the mirror.
- Never force-push.  If the push is rejected as non-fast-forward, the mirror has
  commits `origin/main` lacks.  Show them with
  `git --no-pager log --oneline origin/main..operations-map/main` and ask the
  user how to proceed.
- Do not push other branches or tags unless the user asks.
- SSH auth failures (`Permission denied (publickey)`) need the user's SSH key
  or access to `pmccert/operations-map`; report them rather than switching to
  HTTPS.
