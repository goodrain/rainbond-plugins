import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, ToolDefinition } from "../../llm/types.js";
import type { CompiledSkill } from "../workflows/compiled-types.js";
import {
  createLicenseAwareSkillRouter,
  KUBERNETES_OPS_SKILL_ID,
} from "./license-aware-skill-router.js";
import { createSkillRouter } from "./skill-router.js";

const skill = (id: string): CompiledSkill =>
  ({ id, mode: "embedded", requiredRoles: [], workflow: {} }) as unknown as CompiledSkill;

describe("license-aware skill router", () => {
  it("does not expose Kubernetes routing rules to the delegate LLM when unlicensed", async () => {
    const chat = vi.fn(
      async (_messages: ChatMessage[], _tools?: ToolDefinition[]) => ({
        content: null,
        tool_calls: [],
      })
    );
    const router = createLicenseAwareSkillRouter({
      delegate: createSkillRouter({ llmClient: { chat } }),
      registry: () => [skill("rainbond-app-assistant"), skill(KUBERNETES_OPS_SKILL_ID)],
      canUseKubernetes: vi.fn(async () => false),
    });

    await router.route({
      message: "check pods",
      actor: {
        tenantId: "local",
        userId: "1",
        username: "admin",
        sourceSystem: "rainbond-ui",
        enterpriseId: "eid",
        roles: ["enterprise_admin"],
      },
    });

    const [messages, tools = []] = chat.mock.calls[0];
    expect(messages[0].content).not.toContain(KUBERNETES_OPS_SKILL_ID);
    expect(messages[0].content).not.toContain("Kubernetes Ops Guard");
    expect(tools.map((tool) => tool.function.name)).not.toContain(
      `select_skill_${KUBERNETES_OPS_SKILL_ID}`
    );
  });

  it("includes Kubernetes routing rules in the delegate LLM prompt when licensed", async () => {
    const chat = vi.fn(
      async (_messages: ChatMessage[], _tools?: ToolDefinition[]) => ({
        content: null,
        tool_calls: [],
      })
    );
    const router = createLicenseAwareSkillRouter({
      delegate: createSkillRouter({ llmClient: { chat } }),
      registry: () => [skill("rainbond-app-assistant"), skill(KUBERNETES_OPS_SKILL_ID)],
      canUseKubernetes: vi.fn(async () => true),
    });

    await router.route({
      message: "check pods",
      actor: {
        tenantId: "local",
        userId: "1",
        username: "admin",
        sourceSystem: "rainbond-ui",
        enterpriseId: "eid",
        roles: ["enterprise_admin"],
      },
    });

    const [messages, tools = []] = chat.mock.calls[0];
    expect(messages[0].content).toContain(KUBERNETES_OPS_SKILL_ID);
    expect(messages[0].content).toContain("Kubernetes Ops Guard");
    expect(tools.map((tool) => tool.function.name)).toContain(
      `select_skill_${KUBERNETES_OPS_SKILL_ID}`
    );
  });

  it("rejects a Kubernetes Ops Guard selection when no licensed context exists", async () => {
    const delegate = { route: vi.fn(async () => ({ skillId: KUBERNETES_OPS_SKILL_ID, input: {} })) };
    const router = createLicenseAwareSkillRouter({
      delegate,
      registry: () => [skill("rainbond-app-assistant"), skill(KUBERNETES_OPS_SKILL_ID)],
      canUseKubernetes: vi.fn(async () => false),
    });

    await expect(router.route({
      message: "check pods",
      actor: {
        tenantId: "local",
        userId: "1",
        username: "admin",
        sourceSystem: "rainbond-ui",
        enterpriseId: "eid",
        roles: ["enterprise_admin"],
      },
    })).resolves.toBeNull();

    expect(delegate.route).toHaveBeenCalledWith(
      expect.objectContaining({
        skills: [expect.objectContaining({ id: "rainbond-app-assistant" })],
      })
    );
  });

  it("filters Kubernetes Ops Guard when entitlement lookup fails", async () => {
    const delegate = { route: vi.fn(async () => null) };
    const router = createLicenseAwareSkillRouter({
      delegate,
      registry: () => [skill("rainbond-app-assistant"), skill(KUBERNETES_OPS_SKILL_ID)],
      canUseKubernetes: vi.fn(async () => {
        throw new Error("license service unavailable");
      }),
    });

    await router.route({
      message: "check pods",
      actor: {
        tenantId: "local",
        userId: "1",
        username: "admin",
        sourceSystem: "rainbond-ui",
        enterpriseId: "eid",
        roles: ["enterprise_admin"],
      },
    });

    expect(delegate.route).toHaveBeenCalledWith(
      expect.objectContaining({
        skills: [expect.objectContaining({ id: "rainbond-app-assistant" })],
      })
    );
  });

  it("keeps Kubernetes Ops Guard when a licensed context exists", async () => {
    const delegate = { route: vi.fn(async () => ({ skillId: KUBERNETES_OPS_SKILL_ID, input: {} })) };
    const router = createLicenseAwareSkillRouter({
      delegate,
      registry: () => [skill(KUBERNETES_OPS_SKILL_ID)],
      canUseKubernetes: vi.fn(async () => true),
    });

    await expect(router.route({
      message: "check pods",
      actor: {
        tenantId: "local",
        userId: "1",
        username: "admin",
        sourceSystem: "rainbond-ui",
        enterpriseId: "eid",
        roles: ["enterprise_admin"],
      },
    })).resolves.toMatchObject({ skillId: KUBERNETES_OPS_SKILL_ID });

    expect(delegate.route).toHaveBeenCalledWith(
      expect.objectContaining({
        skills: [expect.objectContaining({ id: KUBERNETES_OPS_SKILL_ID })],
      })
    );
  });
});
