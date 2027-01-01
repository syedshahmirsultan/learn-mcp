import { expect, it } from "vitest";
import { everyTool, rpc } from "./rpc";

// Rule 5 of ARCHITECTURE.md, on the REAL lists the server sends.
// scripts/check-architecture.sh reads the source text, so it can't tell an
// input from an answer, or see a field that was built in another way.

const AN_ID = /^(org|user|company|tenant|organi[sz]ation)_?ids?$/i;

/** Every field name in a JSON Schema, also inside lists and nested objects. */
function fieldNames(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const own = "properties" in schema && !Array.isArray(schema) ? Object.keys(schema.properties as object) : [];
  return [...own, ...Object.values(schema).flatMap(fieldNames)];
}

it("finds an ID field wherever it hides", () => {
  const schema = { properties: { rows: { type: "array", items: { anyOf: [{ properties: { org_id: { type: "string" } } }] } } } };
  expect(fieldNames(schema).filter((name) => AN_ID.test(name))).toEqual(["org_id"]);
});

it("no tool takes a company or user ID as input", async () => {
  const { tools } = await everyTool();
  expect(tools.length).toBeGreaterThan(20);
  const found = tools.flatMap((t) => fieldNames(t.inputSchema).filter((name) => AN_ID.test(name)).map((name) => `${t.name}: ${name}`));
  expect(found).toEqual([]);
});

it("no prompt or resource address takes one either", async () => {
  const { prompts } = (await rpc(1, "prompts/list", {})).result;
  expect(prompts.length).toBeGreaterThan(0);
  const args = prompts.flatMap((p: { arguments?: { name: string }[] }) => (p.arguments ?? []).map((a) => a.name));
  const templates = (await rpc(2, "resources/templates/list", {})).result?.resourceTemplates ?? [];
  const parts = templates.flatMap((t: { uriTemplate: string }) => t.uriTemplate.match(/\w+(?=[,}*])/g) ?? []);
  expect([...args, ...parts].filter((name) => AN_ID.test(name))).toEqual([]);
});
