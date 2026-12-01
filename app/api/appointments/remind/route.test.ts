import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";

const savedSecret = process.env.CRON_SECRET;
afterEach(() => { if (savedSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = savedSecret; });
describe("legacy reminder cron compatibility", () => {
  it("authenticates but never sends", async () => {
    process.env.CRON_SECRET = "test-secret";
    const response = await GET(new Request("http://localhost/api/appointments/remind", { headers: { authorization: "Bearer test-secret" } }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, sending: false, mode: "hospital-relay-compatibility" });
  });
  it("rejects unauthenticated calls", async () => {
    process.env.CRON_SECRET = "test-secret";
    expect((await GET(new Request("http://localhost/api/appointments/remind"))).status).toBe(401);
  });
});
