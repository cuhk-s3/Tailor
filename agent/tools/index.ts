import type {Session} from "../session.ts";
import {sessionTools} from "./session.ts";
import {analysisTools} from "./analysis.ts";
import {capabilitiesTool} from "./capabilities.ts";
import {tuningTools} from "./tuning/tools.ts";
import {sourceTools} from "./changes.ts";

export function compilerTools(s: Session) {
  return [
    ...sessionTools(s),
    capabilitiesTool(s.backend),
    ...analysisTools(s),
    ...tuningTools(s, s.backend),
    ...sourceTools(s, s.backend),
  ];
}
