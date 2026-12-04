import assert from "node:assert/strict";
import { cleanInterviewerContext } from "../server/planner.ts";
const keep = "You manage the platform team. Focus on how he handled the API migration.";
assert.equal(cleanInterviewerContext(keep), keep);
assert.equal(cleanInterviewerContext("My floor is 987654. You lead the team."), "You lead the team.");
assert.equal(cleanInterviewerContext("He wants 987k base. Ask about scale."), "Ask about scale.");
assert.equal(cleanInterviewerContext("Range is $987,000 to 999,000. Ask about scale."), "Ask about scale.");
assert.equal(cleanInterviewerContext("He has 5 years in PM and grew 3 to 40 customers."), "He has 5 years in PM and grew 3 to 40 customers.");
console.log("money filter ok");
