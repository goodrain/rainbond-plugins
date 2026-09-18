import { listCompiledEmbeddedWorkflows } from "./compiled-registry.js";

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  mode: "embedded" | "workspace";
  stages: string[];
}

// Hand-curated narrative-only entries used as a baseline for the LLM router
// and capability prompts. Every skill is now narrative-driven (per
// docs/plans/2026-04-29-narrative-skill-architecture-decision.md), so
// stages is intentionally empty here. compiled-registry can still attach
// a compiled stages list for any future skill that opts into the
// state-machine path.
const EMBEDDED_WORKFLOWS: WorkflowDefinition[] = [
  {
    id: "rainbond-app-assistant",
    name: "Rainbond App Assistant",
    description:
      "Top-level embedded orchestrator for deployment, diagnosis, and verification flows.",
    mode: "embedded",
    stages: [],
  },
  {
    id: "rainbond-fullstack-bootstrap",
    name: "Rainbond Fullstack Bootstrap",
    description:
      "Bootstrap app topology through embedded-safe create and deploy paths.",
    mode: "embedded",
    stages: [],
  },
  {
    id: "rainbond-fullstack-troubleshooter",
    name: "Rainbond Fullstack Troubleshooter",
    description: "Low-risk runtime convergence and bounded repair flow.",
    mode: "embedded",
    stages: [],
  },
  {
    id: "rainbond-delivery-verifier",
    name: "Rainbond Delivery Verifier",
    description: "Final delivery verification and access-path reporting.",
    mode: "embedded",
    stages: [],
  },
  {
    id: "rainbond-template-installer",
    name: "Rainbond Template Installer",
    description: "Install app templates into a verified target app.",
    mode: "embedded",
    stages: [],
  },
  {
    id: "rainbond-app-version-assistant",
    name: "Rainbond App Version Assistant",
    description:
      "Version-center snapshot and rollback workflow. Publish to cloud market / local library is disabled in the current SaaS deployment and must not be offered or invoked.",
    mode: "embedded",
    stages: [],
  },
];

export interface WorkflowRegistry {
  list(): WorkflowDefinition[];
  get(id: string): WorkflowDefinition | null;
}

function listMergedEmbeddedWorkflows(): WorkflowDefinition[] {
  const compiledById = new Map(
    listCompiledEmbeddedWorkflows().map((workflow) => [workflow.id, workflow])
  );
  const merged: WorkflowDefinition[] = [];

  for (const workflow of EMBEDDED_WORKFLOWS) {
    merged.push(compiledById.get(workflow.id) || workflow);
    compiledById.delete(workflow.id);
  }

  for (const workflow of compiledById.values()) {
    merged.push(workflow);
  }

  return merged;
}

export function createWorkflowRegistry(): WorkflowRegistry {
  return {
    list() {
      return listMergedEmbeddedWorkflows();
    },
    get(id: string) {
      return listMergedEmbeddedWorkflows().find((workflow) => workflow.id === id) || null;
    },
  };
}
