// Regenerates fixtures/adversarial.csv. Run with: node scripts/gen-adversarial-fixture.mjs
// Deliberately hostile rows per docs' Verification checklist, padded to 50 rows.
import { writeFileSync } from "node:fs";

const rows = [];
rows.push(["Name", "Email"]);

// clean baseline
rows.push(["Alice Fernandes", "alice.fernandes@example.edu"]);
rows.push(["Bob Rao", "bob.rao@example.edu"]);

// duplicate email, case-insensitive, second row should be dropped and reported
rows.push(["Carol Diaz", "carol.diaz@example.edu"]);
rows.push(["Carol D", "CAROL.DIAZ@example.edu"]);

// invalid email
rows.push(["Dave Patel", "dave[at]example.edu"]);

// comma + embedded quotes inside a quoted field
rows.push(['"Smith, John ""JJ"""', "john.smith@example.edu"]);

// Devanagari name -- must hard-warn, never render silently
rows.push(["अनन्या शर्मा", "ananya.sharma@example.edu"]);

// Arabic name -- second unshapeable script, proves detection isn't Devanagari-only
rows.push(["فاطمة الزهراء", "fatima.z@example.edu"]);

// exactly 60 characters
rows.push(["X".repeat(60), "longname@example.edu"]);

// fully empty row
rows.push(["", ""]);

// missing email
rows.push(["No Email Here", ""]);

// missing name
rows.push(["", "noname@example.edu"]);

// whitespace-only values
rows.push(["   ", "   "]);

// pad to exactly 50 data rows with clean synthetic participants
let n = 1;
while (rows.length - 1 < 50) {
  rows.push([`Student ${String(n).padStart(2, "0")}`, `student${String(n).padStart(2, "0")}@example.edu`]);
  n++;
}

const csv = rows
  .map((r) =>
    r
      .map((cell) => {
        // fields already pre-quoted where needed (the JJ row) are left as-is
        if (cell.startsWith('"')) return cell;
        return cell.includes(",") ? `"${cell.replace(/"/g, '""')}"` : cell;
      })
      .join(",")
  )
  .join("\r\n"); // CRLF on purpose -- tests the newline-mangling path

// prepend a UTF-8 BOM -- tests the BOM-stripping path
writeFileSync("fixtures/adversarial.csv", "﻿" + csv, "utf8");
console.log(`Wrote fixtures/adversarial.csv with ${rows.length - 1} data rows.`);
