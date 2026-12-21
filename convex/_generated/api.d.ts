/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as catalog from "../catalog.js";
import type * as catalogData from "../catalogData.js";
import type * as chat from "../chat.js";
import type * as config from "../config.js";
import type * as desk from "../desk.js";
import type * as firecrawl from "../firecrawl.js";
import type * as http from "../http.js";
import type * as lib_assess from "../lib/assess.js";
import type * as lib_template from "../lib/template.js";
import type * as surveys from "../surveys.js";
import type * as usage from "../usage.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  catalog: typeof catalog;
  catalogData: typeof catalogData;
  chat: typeof chat;
  config: typeof config;
  desk: typeof desk;
  firecrawl: typeof firecrawl;
  http: typeof http;
  "lib/assess": typeof lib_assess;
  "lib/template": typeof lib_template;
  surveys: typeof surveys;
  usage: typeof usage;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
