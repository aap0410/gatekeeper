import api, { route } from "@forge/api";
import Resolver from "@forge/resolver";

/* ---------------- checklist ---------------- */
// Sections are found by heading text in the description (ADF), so teams can use their own templates.
const SECTION_RULES = [
  { id: "risk", label: "Risk assessment", re: /risk (assessment|analysis)|risk level|impact assessment/i },
  { id: "validated", label: "Impact on validated systems", re: /validat(ed|ion) (system|status|impact)|gxp impact|csv impact|computer system validation/i },
  { id: "testing", label: "Test or validation evidence", re: /test (evidence|results|plan)|validation (evidence|summary)|iq\/oq\/pq|verification/i },
  { id: "rollback", label: "Rollback plan", re: /roll ?back|back ?out|contingency/i },
];
const APPROVED = /approved|ready for release|ready for implementation/i;
const APPROVE_COMMENT = /^\s*(?:\/approve|approval granted|approved for release|approved for implementation)\b/i;
const RELEASED = /done|released|closed|implemented|deployed/i;

function adfText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text || "";
  const inner = (node.content || []).map(adfText).join(node.type === "paragraph" || node.type === "heading" ? "" : "\n");
  return node.type === "heading" ? `\n# ${inner}\n` : inner + (node.type === "paragraph" ? "\n" : "");
}

function sectionBody(text, re) {
  // text after a heading or bold label that matches, up to the next heading
  const lines = text.split("\n");
  const i = lines.findIndex((l) => re.test(l) && (l.startsWith("#") || l.length < 80));
  if (i < 0) return null;
  const body = [];
  for (let j = i + 1; j < lines.length && !lines[j].startsWith("#"); j++) body.push(lines[j]);
  return body.join(" ").trim();
}

async function jira(path) {
  const res = await api.asApp().requestJira(path, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Jira ${res.status}: ${await res.text()}`);
  return res.json();
}

async function loadIssue(issueKey) {
  const issue = await jira(route`/rest/api/3/issue/${issueKey}?expand=changelog&fields=summary,description,status,reporter,assignee,attachment,issuelinks,labels,created,updated,comment,project,issuetype`);
  let remote = [];
  try { remote = await jira(route`/rest/api/3/issue/${issueKey}/remotelink`); } catch (e) { remote = []; }
  return { issue, remote };
}

function statusHistory(issue) {
  const out = [];
  for (const h of issue.changelog?.histories || []) {
    for (const it of h.items || []) {
      if (it.field === "status") out.push({ at: h.created, by: h.author?.displayName || "unknown", byId: h.author?.accountId, from: it.fromString, to: it.toString });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export function evaluate(issue, remote) {
  const f = issue.fields;
  const text = adfText(f.description);
  const checks = [];
  for (const r of SECTION_RULES) {
    const body = sectionBody(text, r.re);
    const ok = body !== null && body.replace(/n\/?a|tbd|todo/gi, "").trim().length >= 15;
    checks.push({ id: r.id, label: r.label, ok, detail: ok ? `Found: "${body.slice(0, 120)}"` : body !== null ? "Section is present but empty or TBD." : "No section found in the description." });
  }
  const evidenceCount = (f.attachment || []).length + (remote || []).length + (f.issuelinks || []).filter((l) => /test|validat|verif/i.test(JSON.stringify(l))).length;
  checks.find((c) => c.id === "testing").ok ||= evidenceCount > 0;
  checks.push({ id: "evidence", label: "Evidence attached or linked", ok: evidenceCount > 0, detail: evidenceCount ? `${evidenceCount} attachment(s) or link(s).` : "No attachments, remote links or linked test issues." });

  const hist = statusHistory(issue);
  let approval = hist.find((h) => APPROVED.test(h.to || ""));
  // Many teams record approval as a comment instead of a workflow status. Accept a comment that
  // reads as an approval from someone other than the author, so the check works on a stock workflow.
  let approvalSource = approval ? "status transition" : "";
  if (!approval) {
    const comment = (f.comment?.comments || []).find((c) => APPROVE_COMMENT.test(adfText(c.body) || ""));
    if (comment) {
      approval = { at: comment.created, by: comment.author?.displayName || "unknown", byId: comment.author?.accountId, to: "approved by comment" };
      approvalSource = "comment";
    }
  }
  const release = hist.find((h) => RELEASED.test(h.to || ""));
  const authorIds = new Set([f.reporter?.accountId, f.assignee?.accountId].filter(Boolean));
  checks.push({ id: "approval", label: "Approval recorded", ok: !!approval, detail: approval ? `Approved (${approvalSource}) by ${approval.by} on ${approval.at.slice(0, 10)}.` : "No approval status transition and no approval comment." });
  checks.push({ id: "independent", label: "Approver is independent of the author", ok: !!approval && !authorIds.has(approval.byId), detail: !approval ? "No approval yet." : authorIds.has(approval.byId) ? `${approval.by} is the reporter or assignee.` : `${approval.by} is not the reporter or assignee.` });
  const order = !release || (approval && approval.at <= release.at);
  checks.push({ id: "sequence", label: "Approved before release", ok: order, detail: !release ? "Not released yet." : order ? `Approved ${approval.at.slice(0, 10)}, released ${release.at.slice(0, 10)}.` : `Released ${release.at.slice(0, 10)} before any approval.` });

  const weights = { risk: 20, validated: 15, testing: 15, rollback: 10, evidence: 10, approval: 15, independent: 10, sequence: 5 };
  const score = checks.reduce((s, c) => s + (c.ok ? weights[c.id] || 0 : 0), 0);
  const gaps = checks.filter((c) => !c.ok);
  return { key: issue.key, summary: f.summary, status: f.status?.name, score, verdict: gaps.length === 0 ? "Audit ready" : score >= 60 ? "Gaps to close" : "Not ready", checks, gaps };
}

export function trail(issue) {
  const rows = [{ at: issue.fields.created, by: issue.fields.reporter?.displayName || "unknown", what: "Created the issue" }];
  for (const h of issue.changelog?.histories || []) {
    for (const it of h.items || []) {
      const from = it.fromString ? `"${String(it.fromString).slice(0, 60)}"` : "empty";
      const to = it.toString ? `"${String(it.toString).slice(0, 60)}"` : "empty";
      rows.push({ at: h.created, by: h.author?.displayName || "unknown", what: `${it.field}: ${from} to ${to}` });
    }
  }
  for (const c of issue.fields.comment?.comments || []) rows.push({ at: c.created, by: c.author?.displayName || "unknown", what: `Comment: "${adfText(c.body).replace(/\s+/g, " ").slice(0, 100)}"` });
  return rows.sort((a, b) => a.at.localeCompare(b.at));
}

/* ---------------- Rovo actions ---------------- */
const keyFrom = (payload) => payload?.issueKey || payload?.context?.jira?.issueKey;

export async function checkReadiness(payload) {
  const { issue, remote } = await loadIssue(keyFrom(payload));
  return evaluate(issue, remote);
}

export async function auditTrail(payload) {
  const { issue } = await loadIssue(keyFrom(payload));
  return { key: issue.key, summary: issue.fields.summary, entries: trail(issue) };
}

export async function scanProject(payload) {
  const project = payload?.projectKey || payload?.context?.jira?.projectKey;
  const jql = `project = "${String(project).replace(/"/g, "")}" AND statusCategory != Done ORDER BY updated DESC`;
  const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ jql, maxResults: 25, fields: ["summary"] }),
  });
  const data = await res.json();
  const results = [];
  for (const it of data.issues || []) {
    const { issue, remote } = await loadIssue(it.key);
    const r = evaluate(issue, remote);
    results.push({ key: r.key, summary: r.summary, score: r.score, verdict: r.verdict, gaps: r.gaps.map((g) => g.label) });
  }
  results.sort((a, b) => a.score - b.score);
  return { project, scanned: results.length, failing: results.filter((r) => r.score < 90).length, results };
}

function esc(s) { return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

export async function createRecord(payload) {
  const issueKey = keyFrom(payload);
  const { issue, remote } = await loadIssue(issueKey);
  const r = evaluate(issue, remote);
  const rows = trail(issue);
  const space = await (await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?keys=${payload.spaceKey}`, { headers: { Accept: "application/json" } })).json();
  const spaceId = space.results?.[0]?.id;
  if (!spaceId) return { error: `Confluence space ${payload.spaceKey} not found.` };
  const html = `
<p><strong>Change:</strong> ${esc(issue.key)} ${esc(issue.fields.summary)}<br/><strong>Status:</strong> ${esc(r.status)}<br/><strong>Readiness score:</strong> ${r.score}/100 (${esc(r.verdict)})<br/><strong>Generated:</strong> ${new Date().toISOString().slice(0, 10)} by Gatekeeper from Jira data</p>
<h2>Checklist</h2>
<table><tbody><tr><th>Item</th><th>Result</th><th>Detail</th></tr>${r.checks.map((c) => `<tr><td>${esc(c.label)}</td><td>${c.ok ? "Pass" : "Gap"}</td><td>${esc(c.detail)}</td></tr>`).join("")}</tbody></table>
<h2>Evidence</h2><ul>${(issue.fields.attachment || []).map((a) => `<li>Attachment: ${esc(a.filename)} (${esc(a.created?.slice(0, 10))}, ${esc(a.author?.displayName)})</li>`).join("")}${(remote || []).map((l) => `<li>Link: <a href="${esc(l.object?.url)}">${esc(l.object?.title || l.object?.url)}</a></li>`).join("") || "<li>None</li>"}</ul>
<h2>Audit trail</h2>
<table><tbody><tr><th>When (UTC)</th><th>Who</th><th>What</th></tr>${rows.map((x) => `<tr><td>${esc(x.at.slice(0, 16).replace("T", " "))}</td><td>${esc(x.by)}</td><td>${esc(x.what)}</td></tr>`).join("")}</tbody></table>
<p><em>This record is generated from the Jira history. Approvals shown are the transitions recorded in Jira by the named users.</em></p>`;
  const created = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ spaceId, status: "current", title: `Change record ${issue.key} ${issue.fields.summary}`.slice(0, 250), body: { representation: "storage", value: html } }),
  });
  const page = await created.json();
  if (!created.ok) return { error: `Confluence error ${created.status}`, detail: page };
  const url = `${page._links?.base || ""}${page._links?.webui || ""}`;
  await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ object: { url, title: `Change control record (Gatekeeper)` } }),
  });
  return { created: true, pageId: page.id, url, score: r.score };
}

/* ---------------- issue panel resolver ---------------- */
const ResolverClass = Resolver.default ?? Resolver;
const resolver = new ResolverClass();
resolver.define("getReadiness", async ({ context }) => {
  const key = context.extension.issue.key;
  const { issue, remote } = await loadIssue(key);
  return evaluate(issue, remote);
});
resolver.define("getTrail", async ({ context }) => {
  const { issue } = await loadIssue(context.extension.issue.key);
  return trail(issue).slice(-15);
});
export const handler = resolver.getDefinitions();
