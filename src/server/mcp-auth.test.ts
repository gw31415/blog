import { expect, it } from "vite-plus/test";
import { verifiedCaller } from "./mcp-auth";

it("keeps the verified source and audience preference for an owner", () => {
  const user = { subject: "editor", email: "Editor@Example.test", audiences: ["site", "tools"] };
  expect(verifiedCaller(user, "cookie", "site", "tools")).toEqual({
    identity: "editor@example.test",
    kind: "email",
    source: "cookie",
    origin: "login",
  });
  expect(verifiedCaller(user, "header", "site", "tools")).toEqual({
    identity: "editor@example.test",
    kind: "email",
    source: "header",
    origin: "mcp",
  });
});
it("retains the exact verified service client name", () => {
  const client = { commonName: "Editorial@Tools", audiences: ["tools"] };
  expect(verifiedCaller(client, "header", "site", "tools")).toEqual({
    identity: client.commonName,
    kind: "service",
    source: "header",
    origin: "mcp",
  });
});
