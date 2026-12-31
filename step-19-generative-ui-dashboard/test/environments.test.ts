import { describe, expect, it } from "vitest";
import { ENVIRONMENTS, deployedEnvironment, type Environment } from "../environments";
import { shortName } from "../src/observe/spans";

const all = Object.entries(ENVIRONMENTS);
/** Every name and ID of one environment. IDs of only zeros stand for "local" or "not created yet". */
const identities = (e: Environment) =>
  [e.worker, e.url, ...e.domains, e.authDb.name, e.authDb.id, e.settingsCacheId, ...Object.values(e.hyperdrive)].filter((v) => !/^[0-]+$/.test(v));

describe("the environments", () => {
  it("share no Worker, address, database, cache or Hyperdrive config", () => {
    const seen = all.flatMap(([, e]) => identities(e));
    expect(seen.filter((v, i) => seen.indexOf(v) !== i)).toEqual([]);
  });

  it("are signed in to at their own address: the custom domain if there is one", () => {
    for (const [name, e] of all.filter(([name]) => name !== "development")) {
      const host = new URL(e.url).host;
      expect(e.url, name).toBe(`https://${host}`);
      if (e.domains.length) expect(e.domains, name).toContain(host);
      else expect(host.startsWith(`${e.worker}.`) && host.endsWith(".workers.dev"), name).toBe(true);
    }
  });

  it("must be named by a script that works on a deployed one", () => {
    expect(deployedEnvironment("staging")).toBe(ENVIRONMENTS.staging);
    expect(() => deployedEnvironment(undefined)).toThrow("staging or production");
    expect(() => deployedEnvironment("prod")).toThrow("staging or production");
  });

  it("give the same span names in each", () => {
    for (const [, e] of all) expect(shortName(`${e.worker}-order-imports-dlq`)).toBe("order-imports-dlq");
  });
});
