# Gatekeeper: change control copilot for regulated teams

A Forge app for Jira and Confluence. Gatekeeper scores a change ticket against an audit checklist, explains the
audit trail in plain language, scans a whole project for changes that would fail an audit today, and writes the
Confluence change control record. It reads what is already in Jira. It never approves anything.

Entry for **Codegeist 2026** (Atlassian, Devpost). Deadline 2026-12-22 12:00 PST. Category: experts in healthcare,
finance, manufacturing and other regulated fields. Bonus targets: Best Agents (Rovo) and Best Marketplace published
app.

## Why

Regulated teams (GxP, ISO 13485, SOX) run change control in Jira and keep the record in Confluence. Every audit
asks the same questions: who approved it, was risk assessed, where is the validation evidence, was the approval
recorded before the release. Teams rebuild that story by hand from issue history, comments and linked pages.

## What it does

| Action | What it returns |
|---|---|
| `check-change-readiness` | Reads the ticket fields, description and changelog, scores it against a configurable checklist, returns the score and the gap list |
| `get-audit-trail` | Turns the issue changelog and comments into a dated, plain language who-did-what table |
| `scan-project-readiness` | Runs the readiness check across the open change tickets in a project and returns the failures, worst first |
| `create-change-record` | Writes a Confluence page from the ticket (summary, risk, evidence, approvals, audit table) and links it back to the issue |

Checklist items: risk assessment present, impact on validated systems stated, test or validation evidence linked,
rollback plan present, approver is not the author, approval recorded before the release date.

The issue panel shows the readiness score, the gap list, and a button to generate the record.

## Architecture

```
Jira issue / Rovo chat
        |
   Rovo agent "Gatekeeper"  (rovo:agent, 4 actions)
        |                         |
   Jira REST v3             Confluence REST v2
   (issue, changelog,        (create page, link back
    JQL search)              to the issue)
        |
   Forge function (nodejs22.x)
```

* `manifest.yml`: one `rovo:agent` with four `action` modules, one `jira:issuePanel` (UI Kit, native render),
  five functions, and the Jira and Confluence scopes it needs.
* `src/index.js`: the readiness scoring, ADF parsing (tickets use different templates, so sections are found by
  heading text rather than fixed custom fields), changelog approval detection (approvals are status transitions,
  which also gives approver identity and timestamp), the project scan, and the record writer.
* `src/frontend/index.jsx`: the issue panel.
* `resource/agent/prompt.txt`: the agent instructions and tool-routing rules.

Design notes:
* Approvals are read from **status transitions in the changelog, or from an approval comment** (`/approve`, "approval granted", "approved for release") when a team has no Approved status, so the independence
  check (approver is not the author) and the sequence check (approval before release) work on any workflow.
* Section detection is regex over heading text with a label-length guard, so teams keep their own ticket templates.
* Every action is read-only except `create-change-record`, which writes one Confluence page and one remote link.

## Run it

Requires Node 22 or 24 LTS and the Forge CLI.

```bash
npm install -g @forge/cli
forge login
cd gatekeeper
npm install
forge register          # replaces the app.id placeholder with your app id
forge deploy
forge install --upgrade --site <your-site>.atlassian.net --product jira --non-interactive
```

Then open any Jira issue and pick **Gatekeeper audit readiness** in the issue panel apps. For the agent, open Rovo
and choose **Gatekeeper**, then try "Which open changes in project CHG would fail an audit today?".

Troubleshooting:
* `forge deploy` complains about the runtime: confirm `node -v` is 22 or 24, not 26.
* Install fails with a scope error: the site admin must approve the app scopes on first install.
* Panel blank: the resolver needs `read:jira-work`; check the app's granted scopes in the site's app settings.

## Judge test script

The demo site ships a project `CHG` with four sample change tickets. All demo data is fictional and labeled
"Sample (not real)". A five minute walkthrough:

1. Open `CHG-1`. The panel shows 90 of 100 and one gap: the approver is the reporter, which is the audit finding the tool exists to catch. `CHG-3` shows 75 with an approval missing entirely.
2. Add a rollback plan section to the description, refresh: the panel turns audit ready.
3. Click **Show audit trail**: dated table of who changed what.
4. In Rovo ask "Which open changes in project CHG would fail an audit today?" The scan lists the failures, worst
   first.
5. Ask "Why is CHG-1 not ready?" It explains that the approver was the same person who authored the change.
6. Ask "Write the change control record for CHG-1 in the QA space." Confirm, and the Confluence page is created
   and linked back to the issue.

## AI assistance disclosure

This project was built with AI assistance (Anthropic Claude) for code scaffolding, prompt drafting, and
documentation. All architecture decisions, the checklist design, the demo data, and the review of the final code
are the entrant's own work. No proprietary or customer data is included. Demo data is fictional.

## Third-party components

* **Atlassian Forge** platform and runtime `nodejs22.x`
* **`@forge/api`, `@forge/resolver`, `@forge/react`, `@forge/bridge`** (Atlassian, under the Atlassian developer terms)
* **React 18** (MIT)
* **Jira REST API v3** and **Confluence REST API v2** (Atlassian)

## License

MIT, see `LICENSE`.

