/**
 * 切片端到端验证（throwaway）：拉真实公共仓库 → 出画像。
 * 用法：npx tsx scripts/validate-source-profile.ts
 */
import { fetchRepoManifests, SourceFetchError } from "../src/server/integrations/source-profile/manifest-fetcher.js";
import { buildProjectProfile } from "../src/server/integrations/source-profile/project-profiler.js";

const REPOS: Array<{ label: string; url: string }> = [
  { label: "compose monorepo (example-voting-app)", url: "https://github.com/dockersamples/example-voting-app" },
  { label: "single node service (welcome-to-docker)", url: "https://github.com/docker/welcome-to-docker" },
  { label: "rainbond.app.json (yangkaa/rainbond-copilot)", url: "https://github.com/yangkaa/rainbond-copilot" },
];

async function main() {
  for (const { label, url } of REPOS) {
    console.log(`\n${"=".repeat(72)}\n### ${label}\n    ${url}`);
    const t0 = Date.now();
    try {
      const fetched = await fetchRepoManifests(url, { timeoutMs: 20000 });
      const dt = Date.now() - t0;
      console.log(`  拉取: ${dt}ms | tree=${fetched.tree.length} files | manifests=${fetched.files.length} | truncated=${fetched.truncated}`);
      console.log(`  命中 manifest: ${fetched.files.map((f) => f.path).join(", ")}`);
      const profile = buildProjectProfile(fetched);
      if (!profile.ok) {
        console.log(`  画像: FAIL reason=${profile.reason} (${profile.message})`);
        continue;
      }
      console.log(`  画像: layout=${profile.layout} topology=${profile.topologySource} defaultBranch=${profile.repo?.defaultBranch ?? "?"} services=${profile.services.length}`);
      for (const s of profile.services) {
        console.log(
          `    - ${s.name} [${s.deployKind}]${s.image ? ` image=${s.image}` : ""}` +
            ` lang=${s.language ?? "?"}${s.languageVersion ? "@" + s.languageVersion : ""}` +
            ` fw=${s.framework ?? "-"} ports=[${s.ports.join(",")}] deps=[${s.dependsOn.join(",")}]` +
            (s.volumes.length ? ` vols=${s.volumes.map((v) => v.path).join(",")}` : "") +
            (s.startHint ? ` start="${s.startHint}"` : "")
        );
      }
    } catch (err) {
      const dt = Date.now() - t0;
      if (err instanceof SourceFetchError) {
        console.log(`  拉取失败(${dt}ms): reason=${err.reason} — ${err.message}（应安全降级）`);
      } else {
        console.log(`  异常(${dt}ms):`, err);
      }
    }
  }
}

main();
