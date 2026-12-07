import type { Env } from "../env.js";
import { ScientificRepository } from "../db/scientific-repository.js";
import { WebCandidateRepository } from "../db/web-candidate-repository.js";
import { ScientificService } from "./scientific-service.js";
import { ScientificRunnerService } from "./scientific-runner-service.js";
// @ts-ignore Portable JavaScript adapter.
import { createBabamulClient } from "../../runner-js/babamul-client.mjs";

export function createScientificRunner(env: Env): ScientificRunnerService {
  const history = new ScientificRepository(env.DB);
  return new ScientificRunnerService(env, {
    history,
    candidates: new WebCandidateRepository(env.DB),
    scientific: new ScientificService(env, history),
    createProvider: createBabamulClient,
    fetch: globalThis.fetch,
  });
}
