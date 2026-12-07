import type { Env, ExecutionContextLike } from "../env.js";

export interface RequestContext {
  request: Request;
  env: Env;
  executionContext: ExecutionContextLike;
  url: URL;
  params: Record<string, string>;
  requestId: string;
  now: number;
  ipHash: string | null;
}

export type RouteHandler = (context: RequestContext) => Promise<Response>;

interface Route {
  method: string;
  pattern: string;
  segments: string[];
  handler: RouteHandler;
}

export class Router {
  private readonly routes: Route[] = [];

  get(pattern: string, handler: RouteHandler): void {
    this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: RouteHandler): void {
    this.add("POST", pattern, handler);
  }

  put(pattern: string, handler: RouteHandler): void {
    this.add("PUT", pattern, handler);
  }

  patch(pattern: string, handler: RouteHandler): void {
    this.add("PATCH", pattern, handler);
  }

  delete(pattern: string, handler: RouteHandler): void {
    this.add("DELETE", pattern, handler);
  }

  match(method: string, pathname: string): { handler: RouteHandler; params: Record<string, string> } | null {
    const pathSegments = splitPath(pathname);
    for (const route of this.routes) {
      if (route.method !== method.toUpperCase() || route.segments.length !== pathSegments.length) {
        continue;
      }
      const params: Record<string, string> = {};
      let matches = true;
      for (let index = 0; index < route.segments.length; index += 1) {
        const expected = route.segments[index];
        const actual = pathSegments[index];
        if (!expected || actual === undefined) {
          matches = false;
          break;
        }
        if (expected.startsWith(":")) {
          try {
            params[expected.slice(1)] = decodeURIComponent(actual);
          } catch {
            matches = false;
            break;
          }
        } else if (expected !== actual) {
          matches = false;
          break;
        }
      }
      if (matches) {
        return { handler: route.handler, params };
      }
    }
    return null;
  }

  private add(method: string, pattern: string, handler: RouteHandler): void {
    this.routes.push({ method, pattern, segments: splitPath(pattern), handler });
  }
}

function splitPath(value: string): string[] {
  return value.split("/").filter(Boolean);
}
