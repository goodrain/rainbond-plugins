/** go.mod → 语言/版本富化片段。 */
import type { ManifestInsight } from "./insight.js";

const GO_FRAMEWORK_HINTS: Array<[RegExp, string]> = [
  [/github\.com\/gin-gonic\/gin/, "gin"],
  [/github\.com\/labstack\/echo/, "echo"],
  [/github\.com\/gofiber\/fiber/, "fiber"],
  [/github\.com\/go-chi\/chi/, "chi"],
  [/google\.golang\.org\/grpc/, "grpc"],
];

export function parseGoMod(content: string): ManifestInsight {
  const versionMatch = content.match(/^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m);
  let framework: string | undefined;
  for (const [re, label] of GO_FRAMEWORK_HINTS) {
    if (re.test(content)) {
      framework = label;
      break;
    }
  }
  return {
    language: "go",
    languageVersion: versionMatch ? versionMatch[1] : undefined,
    framework,
    buildSignal: "go.mod",
    notes: [],
  };
}
