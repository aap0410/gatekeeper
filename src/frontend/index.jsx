import React, { useEffect, useState } from "react";
import ForgeReconciler, { Box, Heading, Inline, Lozenge, ProgressBar, Spinner, Stack, Text, Button, DynamicTable } from "@forge/react";
import { invoke } from "@forge/bridge";

const appearance = (v) => (v === "Audit ready" ? "success" : v === "Gaps to close" ? "moved" : "removed");

function App() {
  const [r, setR] = useState(null);
  const [trail, setTrail] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { invoke("getReadiness").then(setR).catch((e) => setErr(String(e))); }, []);
  if (err) return <Text>Could not check this issue: {err}</Text>;
  if (!r) return <Spinner label="Checking change control readiness" />;
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">Readiness {r.score}/100</Heading>
        <Lozenge appearance={appearance(r.verdict)}>{r.verdict}</Lozenge>
      </Inline>
      <ProgressBar value={r.score / 100} appearance={r.score >= 90 ? "success" : "default"} />
      <DynamicTable
        head={{ cells: [{ key: "i", content: "Check" }, { key: "r", content: "Result" }, { key: "d", content: "Detail" }] }}
        rows={r.checks.map((c) => ({ key: c.id, cells: [
          { key: "i", content: c.label },
          { key: "r", content: <Lozenge appearance={c.ok ? "success" : "removed"}>{c.ok ? "Pass" : "Gap"}</Lozenge> },
          { key: "d", content: c.detail },
        ] }))}
      />
      <Box>
        {!trail ? (
          <Button onClick={() => invoke("getTrail").then(setTrail)}>Show audit trail</Button>
        ) : (
          <DynamicTable
            head={{ cells: [{ key: "a", content: "When" }, { key: "b", content: "Who" }, { key: "c", content: "What" }] }}
            rows={trail.map((t, i) => ({ key: String(i), cells: [
              { key: "a", content: t.at.slice(0, 16).replace("T", " ") },
              { key: "b", content: t.by },
              { key: "c", content: t.what },
            ] }))}
          />
        )}
      </Box>
      <Text>Ask Gatekeeper in Rovo chat to write the Confluence change record.</Text>
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
