import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { clusterNodes, type ClusterNode } from "../../src/resolve/cluster.js";
import { EMPTY_SIGNALS, type Signals } from "../../src/resolve/signals.js";

const { resolve } = loadConfig().app;
const node = (label: string, signals: Partial<Signals>, extra: Partial<ClusterNode> = {}): ClusterNode => ({
  label,
  sightingIds: [],
  signals: { ...EMPTY_SIGNALS, names: [label.toLowerCase()], ...signals },
  ...extra,
});

describe("clusterNodes", () => {
  test("a new sighting joins an existing business and takes its id", () => {
    const result = clusterNodes(
      [node("Rang", { phones: ["822012345"] }, { businessId: 7, sightingIds: [1] }), node("rang.goa", { phones: ["822012345"] }, { sightingIds: [2] })],
      resolve,
    );
    expect(result.clusters).toEqual([expect.objectContaining({ businessId: 7, label: "Rang", sightingIds: [1, 2] })]);
    expect(result.businessMerges).toEqual([]);
  });

  test("two businesses that match merge into the older one", () => {
    const result = clusterNodes(
      [node("Rang Two", { phones: ["822012345"] }, { businessId: 9 }), node("Rang", { phones: ["822012345"] }, { businessId: 4 })],
      resolve,
    );
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0]?.businessId).toBe(4);
    expect(result.businessMerges).toEqual([
      { survivorId: 4, mergedId: 9, confidence: "high", reason: "same phone 822012345" },
    ]);
  });

  test("the business with CRM data survives, even if newer", () => {
    const result = clusterNodes(
      [node("Rang", { phones: ["822012345"] }, { businessId: 4 }), node("Rang Two", { phones: ["822012345"] }, { businessId: 9, hasCrmData: true })],
      resolve,
    );
    expect(result.businessMerges).toEqual([expect.objectContaining({ survivorId: 9, mergedId: 4 })]);
  });

  test("two businesses that both have CRM data are not merged, only listed", () => {
    const result = clusterNodes(
      [
        node("Rang", { phones: ["822012345"] }, { businessId: 4, hasCrmData: true }),
        node("Rang Two", { phones: ["822012345"] }, { businessId: 9, hasCrmData: true }),
      ],
      resolve,
    );
    expect(result.clusters).toHaveLength(2);
    expect(result.businessMerges).toEqual([]);
    expect(result.possible).toEqual([{ a: "Rang", b: "Rang Two", reason: "same phone 822012345, but both have CRM data" }]);
  });

  test("clustering its own result again changes nothing", () => {
    const nodes = [
      node("A", { phones: ["111111111"] }, { sightingIds: [1] }),
      node("B", { phones: ["111111111"], instagrams: ["b"] }, { sightingIds: [2] }),
      node("C", { instagrams: ["b"] }, { sightingIds: [3] }),
      node("Shop", { points: [{ lat: 15.69, lng: 73.7 }] }, { sightingIds: [4] }),
      node("Shop", { points: [{ lat: 15.6882, lng: 73.7052 }] }, { sightingIds: [5] }),
    ];
    const first = clusterNodes(nodes, resolve);
    const again = clusterNodes(
      first.clusters.map((cluster, index) => ({ ...cluster, businessId: index + 1 })),
      resolve,
    );
    expect(again.joins).toEqual([]);
    expect(again.businessMerges).toEqual([]);
    expect(again.possible).toEqual(first.possible);
  });
});
