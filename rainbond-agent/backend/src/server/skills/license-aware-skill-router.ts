import type { RequestActor } from "../../shared/types.js";
import type { CompiledSkill } from "../workflows/compiled-types.js";
import {
  KUBERNETES_OPS_SKILL_ID,
  type SkillRouter,
} from "./skill-router.js";

export { KUBERNETES_OPS_SKILL_ID } from "./skill-router.js";

export function createLicenseAwareSkillRouter(input: {
  delegate: SkillRouter;
  registry: () => CompiledSkill[];
  canUseKubernetes: (actor: RequestActor) => Promise<boolean>;
}): SkillRouter {
  return {
    async route(routeInput) {
      const skills = routeInput.skills || input.registry();
      const actor = routeInput.actor;
      let kubernetesAvailable = false;
      if (actor?.roles.includes("enterprise_admin")) {
        try {
          kubernetesAvailable = await input.canUseKubernetes(actor);
        } catch {
          kubernetesAvailable = false;
        }
      }
      const choice = await input.delegate.route({
        ...routeInput,
        skills: filterKubernetesSkill(skills, kubernetesAvailable),
      });
      if (choice?.skillId !== KUBERNETES_OPS_SKILL_ID) return choice;
      if (!actor?.roles.includes("enterprise_admin")) return null;
      return kubernetesAvailable ? choice : null;
    },
  };
}

export function filterKubernetesSkill(
  skills: CompiledSkill[],
  kubernetesAvailable: boolean
): CompiledSkill[] {
  return kubernetesAvailable
    ? skills
    : skills.filter((skill) => skill.id !== KUBERNETES_OPS_SKILL_ID);
}
