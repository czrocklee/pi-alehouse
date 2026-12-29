import assert from "node:assert/strict";
import { formatCost } from "@pi-alehouse/joinery/format";

assert.equal(formatCost(1.005, { digits: 3, partial: true }), "≥$1.005");
