import { describe, expect, it } from "vitest";

import {
  attachResultRefToToolOutput,
  extractResultRef,
  extractTargetRef,
} from "./mutation-navigation-ref.js";

describe("mutation-navigation-ref", () => {
  it("extracts a rich service target ref from enriched mutable tool arguments", () => {
    expect(
      extractTargetRef({
        team_name: "team-a",
        region_name: "region-a",
        app_id: 12,
        service_id: "svc-1",
        service_alias: "api",
      })
    ).toEqual({
      kind: "service",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
      service_id: "svc-1",
      service_alias: "api",
    });
  });

  it("keeps the operation on service refs so the UI can route multi-mode tools", () => {
    expect(
      extractTargetRef({
        team_name: "team-a",
        region_name: "region-a",
        app_id: 12,
        service_id: "svc-1",
        service_alias: "api",
        operation: "replace_build_envs",
      })
    ).toEqual({
      kind: "service",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
      service_id: "svc-1",
      service_alias: "api",
      operation: "replace_build_envs",
    });
  });

  it("builds a created-component result ref from output and input scope", () => {
    expect(
      extractResultRef(
        "rainbond_create_component_from_image",
        {
          team_name: "team-a",
          region_name: "region-a",
          app_id: 12,
        },
        {
          service_id: "svc-new",
          service_alias: "worker",
          service_cname: "worker",
        }
      )
    ).toEqual({
      kind: "service",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
      service_id: "svc-new",
      service_alias: "worker",
      service_cname: "worker",
    });
  });

  it("builds an app-level result ref for delete-component so the UI can fall back to app overview", () => {
    expect(
      extractResultRef(
        "rainbond_delete_component",
        {
          team_name: "team-a",
          region_name: "region-a",
          app_id: 12,
          service_id: "svc-old",
          service_alias: "api",
        },
        {
          deleted: true,
          app_id: 12,
        }
      )
    ).toEqual({
      kind: "app",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
    });
  });

  it("attaches result_ref into successful tool output without mutating failures", () => {
    const augmented = attachResultRefToToolOutput(
      "rainbond_manage_component_ports",
      {
        team_name: "team-a",
        region_name: "region-a",
        app_id: 12,
        service_id: "svc-1",
        service_alias: "api",
      },
      {
        isError: false,
        structuredContent: {
          ok: true,
        },
      }
    );

    expect((augmented.structuredContent as any)?.result_ref).toEqual({
      kind: "service",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
      service_id: "svc-1",
      service_alias: "api",
    });

    expect(
      attachResultRefToToolOutput(
        "rainbond_manage_component_ports",
        {
          team_name: "team-a",
          region_name: "region-a",
          app_id: 12,
          service_id: "svc-1",
        },
        {
          isError: true,
          structuredContent: {
            ok: false,
          },
        }
      )
    ).toEqual({
      isError: true,
      structuredContent: {
        ok: false,
      },
    });
  });

  it("attaches a service result_ref for component build tools", () => {
    const augmented = attachResultRefToToolOutput(
      "rainbond_build_component",
      {
        team_name: "team-a",
        region_name: "region-a",
        app_id: 12,
        service_id: "svc-1",
        service_alias: "api",
      },
      {
        isError: false,
        structuredContent: {
          ok: true,
        },
      }
    );

    expect((augmented.structuredContent as any)?.result_ref).toEqual({
      kind: "service",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
      service_id: "svc-1",
      service_alias: "api",
    });
  });

  it("falls back to an app result_ref for app operation tools with service_ids", () => {
    const augmented = attachResultRefToToolOutput(
      "rainbond_operate_app",
      {
        team_name: "team-a",
        region_name: "region-a",
        app_id: 12,
        service_ids: ["svc-1"],
        action: "restart",
      },
      {
        isError: false,
        structuredContent: {
          ok: true,
        },
      }
    );

    expect((augmented.structuredContent as any)?.result_ref).toEqual({
      kind: "app",
      team_name: "team-a",
      region_name: "region-a",
      app_id: 12,
    });
  });
});
