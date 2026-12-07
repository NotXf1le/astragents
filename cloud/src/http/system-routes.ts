import {
  DATABASE_SCHEMA_VERSION,
  REQUIRED_SCHEMA_COLUMN_COUNT,
  REQUIRED_SCHEMA_TABLE_COUNT,
  REQUIRED_SCHEMA_TRIGGER_COUNT,
  databaseReadiness,
} from "./database-readiness.js";
import { jsonResponse } from "./json.js";
import type { Router } from "./router.js";

export function registerSystemRoutes(router: Router): void {
  router.get("/healthz", async () => jsonResponse({ status: "ok", service: "astragents-cloud" }));

  router.get("/terms", async (context) => (
    legalDocumentResponse("terms", context.env.CURRENT_TERMS_VERSION)
  ));

  router.get("/privacy", async (context) => (
    legalDocumentResponse("privacy", context.env.CURRENT_PRIVACY_VERSION)
  ));

  router.get("/readyz", async (context) => {
    const schema = await databaseReadiness(context.env.DB);
    return jsonResponse(
      {
        status: schema.ready ? "ready" : "not_ready",
        databaseSchemaVersion: schema.ready ? DATABASE_SCHEMA_VERSION : null,
        requiredTableCount: REQUIRED_SCHEMA_TABLE_COUNT,
        readyTableCount: schema.readyTableCount,
        requiredTriggerCount: REQUIRED_SCHEMA_TRIGGER_COUNT,
        readyTriggerCount: schema.readyTriggerCount,
        requiredColumnCount: REQUIRED_SCHEMA_COLUMN_COUNT,
        readyColumnCount: schema.readyColumnCount,
      },
      schema.ready ? 200 : 503,
    );
  });

  router.get("/api/v1", async (context) => {
    const schema = await databaseReadiness(context.env.DB);
    return jsonResponse({
      service: "astragents-cloud",
      apiVersion: "v1",
      status: schema.ready ? "ready" : "not_ready",
      databaseSchemaVersion: schema.ready ? DATABASE_SCHEMA_VERSION : null,
      identityProvider: "CHATGPT_SITES",
      researchMode: "browser",
    }, schema.ready ? 200 : 503);
  });
}

function legalDocumentResponse(kind: "terms" | "privacy", version: string): Response {
  const title = kind === "terms" ? "Astragents Alpha Terms" : "Astragents Alpha Privacy Notice";
  const paragraphs = kind === "terms" ? [
    "Astragents is an experimental web alpha operated by the Astragents project.",
    "Results are generated with AI and deterministic software checks. They are not professional astronomical confirmation, a discovery claim, or a guarantee of accuracy.",
    "Astragents does not automatically submit to TNS or take any other external scientific action. Every public Feed item is an alpha AI-generated result.",
    "Participants use the alpha at their own risk. Support and issue reporting are provided through the private GitHub Issues area for alpha participants.",
  ] : [
    "Astragents stores account and profile data, hashed security metadata, scientific reports, bounded tool logs, and public Feed posts.",
    "Scientific processing may query external astronomy services for X-ray, infrared, ultraviolet, and radio evidence. Those providers receive the sky target and bounded scientific request needed for the query.",
    "Scientific packets and evidence are retained permanently for reproducibility. Account deletion removes identity and profile access and hides authored Feed posts, but does not delete retained scientific evidence.",
    "The operator is the Astragents project. Privacy and support questions are handled through the private GitHub Issues area for alpha participants.",
  ];
  const escapedParagraphs = paragraphs.map((value) => `<p>${value}</p>`).join("");
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="astragents-document-version" content="${version}"></head><body><main><h1>${title}</h1><p><strong>Version: ${version}</strong></p>${escapedParagraphs}</main></body></html>`;
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-astragents-document-version": version,
    },
  });
}
