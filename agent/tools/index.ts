import type {Session} from "../session.ts";
import {sessionTools} from "./session.ts";
import {analysisTools, profileTool} from "./analysis.ts";
import {capabilitiesTool} from "./capabilities.ts";
import {exposureTool, tuningTools} from "./tuning/tools.ts";
import {sourceTools} from "./changes.ts";

export function compilerTools(s: Session) {
  return [
    ...sessionTools(s),
    capabilitiesTool(s),
    ...analysisTools(s),
    ...(s.backend.collectProfile ? [profileTool(s)] : []),
    ...(s.backend.exposeParameters ? [exposureTool(s)] : []),
    ...tuningTools(s, s.backend),
    ...sourceTools(s),
  ];
}
