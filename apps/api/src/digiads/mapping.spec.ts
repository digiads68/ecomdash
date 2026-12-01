import { mapOrgRole, mapPlan, pickEntitlement, signWebhook, verifyWebhookSignature } from "./mapping";

const MAP = "ecomdash-free:STARTER,ecomdash-pro:PRO,ecomdash-enterprise:ENTERPRISE";

describe("Digiads ID mapping", () => {
  it("maps workspace roles; billing reads like a member", () => {
    expect(["owner", "admin", "billing", "member", undefined].map(mapOrgRole)).toEqual(["OWNER", "ADMIN", "MEMBER", "MEMBER", "MEMBER"]);
  });

  it("maps plans to the shop-limit plan; no entitlement or unknown plan → STARTER", () => {
    expect(mapPlan({ plan: "ecomdash-pro", status: "trialing" }, MAP)).toBe("PRO");
    expect(mapPlan({ plan: "ecomdash-pro", status: "past_due" }, MAP)).toBe("PRO");
    expect(mapPlan({ plan: "ecomdash-pro", status: "none" }, MAP)).toBe("STARTER");
    expect(mapPlan({ plan: "ads-pro", status: "active" }, MAP)).toBe("STARTER");
    expect(mapPlan(null, MAP)).toBe("STARTER");
  });

  it("picks the entitlement of our product from claim, list or wrapper", () => {
    const e = { subject: "org_a", product: "ecomdash", plan: "ecomdash-pro", status: "active", features: ["dashboard"], until: 1 };
    expect(pickEntitlement(e, "ecomdash")?.plan).toBe("ecomdash-pro");
    expect(pickEntitlement([{ ...e, product: "ads" }, e], "ecomdash")?.subject).toBe("org_a");
    expect(pickEntitlement({ entitlements: [e] }, "ecomdash")?.features).toEqual(["dashboard"]);
    expect(pickEntitlement({ ...e, product: "ads" }, "ecomdash")).toBeNull();
  });

  it("verifies Standard Webhooks signatures, rejects tampering and stale timestamps", () => {
    const secret = `whsec_${Buffer.from("test-secret-0123456789").toString("base64")}`;
    const now = 1_800_000_000;
    const body = JSON.stringify({ type: "user.updated", data: { sub: "usr_1" } });
    const sig = signWebhook(secret, "msg_1", String(now), body);
    expect(verifyWebhookSignature(secret, "msg_1", String(now), `v1,bogus ${sig}`, body, now)).toBe(true);
    expect(verifyWebhookSignature(secret, "msg_1", String(now), sig, body.replace("usr_1", "usr_2"), now)).toBe(false);
    expect(verifyWebhookSignature(secret, "msg_2", String(now), sig, body, now)).toBe(false);
    expect(verifyWebhookSignature(secret, "msg_1", String(now), sig, body, now + 301)).toBe(false);
    expect(verifyWebhookSignature("", "msg_1", String(now), sig, body, now)).toBe(false);
  });
});
