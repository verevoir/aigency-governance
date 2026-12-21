# aigency-governance

The review, as one reusable GitHub workflow. It runs the published
`@verevoir/review` panel (`aigency-review`) over a pull request's diff, with
the lenses derived from the practices in `verevoir/aigency-guardrails`. Nothing
that consumes the review holds a copy of the runner or the lens set.

## Add the review to a repository

One file, and that is the whole of it.

`.github/workflows/review.yml`:

```yaml
name: review
on: pull_request
jobs:
  review:
    permissions:
      contents: read
      checks: read
    uses: verevoir/aigency-governance/.github/workflows/review.yml@<commit-sha> # <tag or date>
    secrets:
      anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
      governance-token: ${{ secrets.GOVERNANCE_TOKEN }}
```

Callers should pin this workflow by commit SHA, as above, not a branch. That
pin also fixes the reviewer version, so keep it current: bump the SHA when this
repository changes the reviewer pin or the workflow. The existing callers still
use `@main` until their pin PRs land.

### What the workflow does, and its interface

- **The reviewer is pinned and installed from npm.** The workflow installs the
  published `@verevoir/review` at one exact version, declared once in
  `review.yml` (`REVIEWER_PACKAGE`; transitive dependencies are pinned from
  `@verevoir/review` 0.3.5, which bundles its two runtime dependencies (`@verevoir/llm`, `@anthropic-ai/sdk`)), into the runner's temporary directory,
  outside your repository, with `--ignore-scripts`, and runs it there. It is
  not built from this repository. Your pull request's tree is only read, as the
  diff and as `--context-root` files; nothing in it is installed or run.
  Callers should pin this workflow by SHA, so that pin pins the reviewer
  version too.
- **The lenses come from the practices corpus.** `verevoir/aigency-guardrails`
  is checked out at `guardrails-ref` (default `main`) and the lenses are
  derived from `corpus/practices`. The job summary records the reviewer version
  and the corpus commit the verdict was judged against.
- **The job** has `timeout-minutes: 20` and permissions of exactly
  `contents: read` and `checks: read`. Nothing is written to your repository.

| Kind   | Name                | Required                      | Meaning                                                                                                                       |
| ------ | ------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| secret | `anthropic-api-key` | **yes**                       | The key the panel calls a model with, once per lens.                                                                          |
| secret | `governance-token`  | **yes**                       | Reads the private `verevoir/aigency-guardrails` corpus. Must have `contents: read` on it. It no longer reads this repository. |
| input  | `guardrails-ref`    | no                            | Revision of `aigency-guardrails` the lenses are derived from. Default `main`.                                                 |
| input  | `model`             | no                            | Overrides the pinned judge. Blank means the reviewer's own default; with `reviewer: harness`, `HARNESS_DEFAULT_MODEL`.        |
| input  | `governance-ref`    | no                            | **Accepted but unused.** Kept so callers that still pass it keep working; it no longer selects anything.                      |
| input  | `reviewer`          | no                            | `aigency-review` (the default) or `harness` (the candidate, on trial). Any other value fails the first step.                  |
| secret | `harness-token`     | only with `reviewer: harness` | Reads the private `verevoir/harness` repository. Must have `contents: read` on it. Unread by the default reviewer.            |

**Every caller's job must grant `contents: read` and `checks: read`**, as the
example above does. A called workflow cannot exceed its caller's grant, and
`review.yml` needs `checks: read` to list the pull request's other checks. If
the calling job grants less (and the repository default is the restricted
`read`, which does not include `checks`), the run fails at startup with no jobs,
and the check silently does not appear.

**`aigency-guardrails` is private, so the token behind `governance-token` needs
`contents: read` on `verevoir/aigency-guardrails`.** A token that can read only
your own repository, including the default `GITHUB_TOKEN`, cannot do this and
fails the corpus checkout with `Repository not found`. **Migration:** existing
callers' `GOVERNANCE_TOKEN` previously needed only read access to this
repository; it now also needs `contents: read` on `aigency-guardrails`.

**The workflow's own input is `governance-token` — that name is fixed. The
name of the secret behind it, on the right of `secrets.`, is not.** Nothing
downstream ever reads the secret's own name, only its value, so your
repository may call it anything, as long as it is mapped to
`governance-token` on the left. `GOVERNANCE_TOKEN` above is shown because it
is the name existing consumers use — not because that name is required.
This is stated explicitly because an unmarked example reads as a requirement,
and getting it wrong is not loud: a secret referenced by a name that does not
exist on your repository resolves to an empty string, which still satisfies the
reusable workflow's `required: true`, and the run fails later at the
cross-repository corpus checkout with `Repository not found` — a message that
does not point back at a naming mismatch in your own workflow file.
`design/stories/S01e-name-the-token-what-it-is.md` in
`verevoir/aigency-rebuild` records this exact failure shape once already,
for this same input: a caller referenced a secret that did not exist at
all, and the run failed silently one step downstream rather than naming
the missing secret.

Your repository gets no copy of the lens set, the prompts or the runner. The
reviewer arrives at the version this workflow pins, and the bar arrives from the
practices corpus at `guardrails-ref` — which is the point of there being one
home: a fix to the corpus reaches every repository on its next run, rather than
whenever someone remembers to re-vendor it.

Most repositories should leave `guardrails-ref` and `model` alone. Changing
`model` means your repository is judged by a different model from every other
one, which is a bar that has moved without anyone deciding to move it.

### The secrets, and where to put them

**Settings → Secrets and variables → Actions → New repository secret.**

The names below are illustrative; the workflow inputs they satisfy are fixed.

| Name                | What it is for                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ANTHROPIC_API_KEY` | Satisfies `anthropic-api-key`. The panel calls a model once per lens.                                                                                                                                                                |
| `GOVERNANCE_TOKEN`  | Satisfies `governance-token`. Required. It reads `verevoir/aigency-guardrails`, which is private, so it must have `contents: read` on that repository. The default `GITHUB_TOKEN` is scoped to _your_ repository and cannot do this. |

On GitHub Free, organization secrets do not reach private repositories, so a
private caller must set `GOVERNANCE_TOKEN` (and `ANTHROPIC_API_KEY`) as
repository secrets.

If `anthropic-api-key` is missing or blank, the first step of the job fails and
names it. A blank value counts as missing: an unset secret in Actions arrives as
the empty string, which still satisfies `required: true`. A blank
`governance-token` fails the same step with a message naming the repository
secret to add. An under-scoped one fails later, at the corpus checkout, with
`Repository not found`.

**Governance's own self-review.** `review-pr.yml` calls
`verevoir/aigency-governance/.github/workflows/review.yml@main`, so the review
definition comes from main, so a PR's changes to `review.yml` do not affect its
own review; they take effect from the next PR after merge, and the shape tests
in this repository still check `review.yml` before merge. `review-pr.yml` itself
is read from the PR, like any workflow file, so this guards against accidental
self-review drift, not against a same-repository writer, who can already run
workflows with the repository's secrets. Fork PRs receive no secrets. `@main` is
deliberate here because main is the base; other callers should pin by SHA.

## Trying the candidate reviewer

`reviewer: harness` reviews the pull request with the candidate,
`harness review` from `verevoir/harness`, instead of `aigency-review`. It is
for a first trial, to compare the two; it is not yet a replacement. A caller
that does not pass `reviewer` gets the default reviewer, exactly as before.

What the job does with it:

- It sets up Node 24 (the candidate requires it), removes `setup-node`'s
  problem matchers, and fetches `verevoir/harness` at **one pinned commit**,
  `HARNESS_COMMIT` in `review.yml`, the one place it lives, into the runner's
  temporary directory, never into your repository's tree. It is plain `git`,
  since `actions/checkout` refuses a path outside the workspace. The fetch
  uses `harness-token`, which reaches git only through a credential helper
  given in the step's `env:` (`GIT_CONFIG_*`, with the system and global
  helpers reset first, so no other helper is asked or told): it is in no
  argument, URL or config file, and nothing persists after that step. The
  commit fetched is checked against the pin, then, in a step of its own
  ("Install the candidate"), installed from its own lockfile with
  `npm ci --ignore-scripts` and built with its own `npm run build`. Nothing
  from your pull request's tree is installed, built or run.
- It runs `harness review --no-graph` (no context graph is needed or used),
  with the same diff, checks file and practices corpus as the default
  reviewer, the title, and the description always written to a file (the
  candidate requires `--description`, so an empty body is an empty file). The
  title, the body and the pull request's number reach the shell through `env:`
  only. The review's name is made from the repository (its `/` made `:`), the
  pull request's number, the run's id and its attempt, so a re-run never
  repeats one.
- The name must be 1 to **160** characters of the candidate's name alphabet
  (`A-Z a-z 0-9 . _ : # @ + -`, no `/`), or the step stops as could-not-run
  before the candidate runs. 160 is the candidate's 195 characters for a
  conversation name, less the 6 of `.ask1/` and 29 kept for the lens tag in
  each lens's `<name>.ask1/<lens>` (the longest tag in the corpus today,
  `failure-modes`, is 13).
- The candidate prints no title, description, diff, checks or model reply, but
  its output is printed between `::stop-commands::` and its resume line all
  the same, with a fresh random token each run (no token, and the step stops
  before the candidate runs). The resume line always starts on a line of its
  own, whatever the candidate printed last. Its Markdown report is a file,
  read only by the steps after it.
- The step has `timeout-minutes: 15`: the job's 20, less about 5 for the
  checkouts, the fetch and the build before it (not yet measured). A run that
  hangs is stopped there rather than by the job's limit, so the steps that
  publish the report and take the verdict still run, and say could not run.
- The model is named on the candidate's `anthropic` route, as
  `HARNESS_MODEL_REASONING=anthropic:<model>`, called with
  `anthropic-api-key`. `<model>` is the `model` input, or, when it is blank,
  `HARNESS_DEFAULT_MODEL` in `review.yml`, `claude-opus-5-5`. That is the
  default `@verevoir/review` 0.3.5 itself documents (`AIGENCY_REVIEW_MODEL`
  in its README's settings), so a trial compares programs and not models.
- Its Markdown report is appended to the job summary, after a provenance
  section naming the candidate's commit (read back from its checkout) and the
  corpus's commit. With no report, the summary says so. The verdict is set out
  under "What comes back".

Permissions are unchanged (`contents: read`, `checks: read`), and nothing is
posted to the pull request.

To try it (a first trial is best run on `verevoir/aigency-guardrails`: it
already calls this workflow pinned by SHA, so each of its pull requests has a
default reviewer's verdict to compare with; its pull requests come from
members; and its corpus is the bar both reviewers read):

1. Make a token that can read `verevoir/harness`: `contents: read` on that
   repository, and nothing else is needed. A fine-grained token scoped to
   `verevoir/harness` alone (or to it and `aigency-guardrails`) is the least
   it can be. Do not assume your `GOVERNANCE_TOKEN` can read it: a token
   scoped to `aigency-guardrails` cannot.
2. Add it as a repository secret (on GitHub Free, a private repository does
   not receive organization secrets). Any name will do; `HARNESS_TOKEN` is
   used below.
3. Pass `reviewer` and the secret:

```yaml
uses: verevoir/aigency-governance/.github/workflows/review.yml@<commit-sha>
with:
  reviewer: harness
secrets:
  anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
  governance-token: ${{ secrets.GOVERNANCE_TOKEN }}
  harness-token: ${{ secrets.HARNESS_TOKEN }}
```

Add that as a **second job** beside the existing review job, which stays as it
is, and do not make the second job a required check.

**Cost.** No `HARNESS_SPEND_LIMIT` is set (see below), and each lens is asked
at most twice. Check that this is acceptable on `anthropic-api-key` before
enabling it.

**Order.** The branch `task/review-pull-request-target` (not yet merged) adds
an author-admission step and moves the workflow to `pull_request_target`. If
it lands, every candidate step must run after that admission step: under
`pull_request_target` an admitted outsider's pull request runs with
`harness-token` too.

A blank `harness-token` with `reviewer: harness` fails the first step, naming
it. An under-scoped one fails at "Fetch the candidate".

What the candidate does **not** do that the default reviewer does, so a
difference in verdicts during the trial may come from these:

- **It is not given the changed files in full.** The default reviewer reads
  touched files and their references under `--context-root`; the candidate has
  no such input and judges the diff alone.
- **It merges no findings.** The default reviewer de-duplicates findings
  across lenses; the candidate lists each lens's findings as they came.
- **It has no "nothing in scope" verdict.** Its verdicts are approved,
  rejected and could not run. A change no lens has anything to say about is
  approved, or, if a lens did not run, could not run.
- It does not downgrade a blocking finding that quotes no practice signal; a
  blocking finding has only to name one of its lens's practices.
- It sets no spend limit here (`HARNESS_SPEND_LIMIT` is not set: the candidate
  has no default weights, and made-up prices would be a wrong limit). Each
  lens is asked at most twice.

`review-pr.yml`, this repository's own review, stays on the default reviewer.

## What comes back

The default reviewer (`aigency-review`) reports one of four outcomes, and its
exit code decides the check:

| Outcome          | Heading                       | Exit | What it means                                                                                                                                                                                                                               |
| ---------------- | ----------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| approved         | `## Review: Approved`         | 0    | Every lens that had something in scope reviewed it, and nothing held the change up. Non-blocking findings may still be listed.                                                                                                              |
| nothing in scope | `## Review: Nothing in scope` | 0    | Every lens completed its judgement and found nothing within its own declared dimension (a docs-only diff, say). A completed review, reported under its own heading; the check is green.                                                     |
| rejected         | `## Review: Rejected`         | 1    | At least one lens raised a blocking finding. The report says what.                                                                                                                                                                          |
| could not run    | `## Review: Could not run`    | 1    | The review did not happen: bad arguments, an unreadable corpus, no `lens:` tags, an empty diff, a missing key, and so on. Red **on purpose**: a green badge over a review that never ran is worse than a red one over a review that failed. |

So, for the default reviewer, the check is green for approved and nothing in
scope (which now exits 0, not 1), and red for everything else. A lens that did not run is named in the report before any findings, and
it keeps the panel from approving: addressing the findings and not noticing the
gap is the failure that matters.

The CLI appends its report to the job summary itself, and the workflow does not
append it again. When the CLI exits 1, the **Take the verdict** step adds an
annotation to the Checks tab: one saying the review did not approve if the report
heading is `Rejected`; an empty, missing, `Could not run` or unrecognised report
is reported as could-not-run. A green
run emits no annotation, only the job summary. The report is not posted as a
pull request comment, deliberately — that would need `pull-requests: write`
granted by your workflow, and this job reads a contributor-authored diff and a
contributor-authored title.

With `reviewer: harness` there are three outcomes, and the check is decided by
the report's first line and the candidate's exit code **together**: exit 0
with `## Review: Approved` is approved (green); exit 10 with
`## Review: Rejected` is did not approve; anything else is could not run.
"Take the candidate's verdict" runs on success too, since exit 0 alone is not
trusted. Each red outcome adds one annotation, which says which case it was:
the candidate's step recorded no exit code (it stopped first; its log says
why); the candidate exited with a code and wrote no report (its log says why);
exit 11 with `## Review: Could not run` (the report says why); or the exit
code and the first line disagree, and neither is taken.

An empty diff is refused as `Could not run` rather than approved. It usually
means a wiring problem — a diff computed against the wrong base, or a shallow
clone with no merge base — and lenses reviewing nothing would each find nothing
wrong.

### On a fork's pull request

Secrets are not passed to workflows triggered from a fork, so all of them
arrive blank. The run fails at the very first step in the job — "Confirm the key is
available before doing anything expensive" — which checks `anthropic-api-key`
before any checkout or install runs. The corpus is never fetched and the
reviewer is never installed; with `reviewer: harness`, the candidate is never
fetched.

The outcome is right: the run is red, and your key is not spent reviewing a
diff written by someone outside your repository. The message is
`ANTHROPIC_API_KEY is not available to this workflow.`, from the workflow
step's own `::error` lines.

## Running it locally

Run the published CLI against a checkout of the practices corpus. It needs full
history for `--base` (`fetch-depth: 0` in CI; a normal clone locally), and a
`claude` login or an `ANTHROPIC_API_KEY`:

```sh
npx -y -p @verevoir/review@<version> aigency-review \
  --base origin/main \
  --title "what you are reviewing" \
  --practices /path/to/aigency-guardrails/corpus/practices
```

The version to use is `REVIEWER_PACKAGE` in `.github/workflows/review.yml`, the
one place it lives.

The diff can instead come from stdin, as the workflow does it:

```sh
git diff --merge-base origin/main HEAD | npx -y -p @verevoir/review@<version> aigency-review \
  --practices /path/to/aigency-guardrails/corpus/practices \
  --context-root .
```

Other flags the workflow uses: `--description-file <path>` (the PR description),
`--checks-file <path>` (CI check results, shown to the lenses verbatim) and
`--context-root <dir>` (a checked-out tree, so touched files are shown in full;
in CI it is the pull request's merge commit). `--print-lenses` with `--practices` prints the derived lenses and
exits without a model call. `aigency-review --help` lists the rest, and the
`@verevoir/review` README is the reference.

The route is chosen by the environment: `ANTHROPIC_API_KEY` (or
`ANTHROPIC_API_KEY_FILE`) selects the billed API route; with neither set the
CLI uses your logged-in `claude` CLI. GitHub Actions always has the key
configured, so it always uses the billed route.

## Settings

With `reviewer: harness` the job sets the candidate's one required setting,
`HARNESS_MODEL_REASONING` (see "Trying the candidate reviewer"), and none of
the table below. Otherwise, read by the `aigency-review` CLI, not by this
repository:

| Variable                    | Default                                                                                  | Notes                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`         | — (the `claude` CLI route when unset)                                                    | Selects the billed Anthropic API route. In the workflow it comes from `anthropic-api-key`.                                                      |
| `ANTHROPIC_API_KEY_FILE`    | — (then `$XDG_CONFIG_HOME/verevoir/anthropic.key` or `~/.config/verevoir/anthropic.key`) | A path to read the key from. A path you name that is missing, blank or unreadable blocks the run rather than falling back to the keyless route. |
| `AIGENCY_REVIEW_MODEL`      | the reviewer's own pinned default                                                        | In the workflow, set from the `model` input; blank means the default. The same commit judged by two models is two verdicts.                     |
| `AIGENCY_REVIEW_MAX_TOKENS` | the reviewer's own default                                                               | A value that is present and not a positive whole number is refused, never silently replaced.                                                    |
| `GITHUB_STEP_SUMMARY`       | set by GitHub Actions                                                                    | When set, the CLI appends its report there.                                                                                                     |

## What this is not

It is not a substitute for a human reviewer, and it does not merge anything. It
produces a verdict and a report; what happens next is a decision someone else
makes.
