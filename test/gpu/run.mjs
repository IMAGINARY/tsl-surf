/**
 * Node side of the GPU finder tests: serve test/gpu via vite, drive it in
 * headless Chrome (puppeteer, WebGPU with SwiftShader fallback — same stack
 * three.js e2e uses), pull window.__results, and assert roots against the
 * expectations in cases.mjs.
 *
 * Usage: node test/gpu/run.mjs   (npm run test:gpu)
 */
import { createServer } from "vite";
import puppeteer from "puppeteer";
import { CASES } from "./cases.mjs";
import { BISECTOR_CASES } from "./bisector-cases.mjs";
import { SIGNCOUNTER_CASES } from "./signcounter-cases.mjs";
import { GETS_CASES, INTERVAL_CASES, NEXT_CASES } from "./traverse-cases.mjs";

let failed = 0;
function check(name, cond) {
  if (!cond) {
    console.error("FAIL:", name);
    failed++;
  } else {
    console.log("ok  :", name);
  }
}

/**
 * Aggregate variant of check(): one line per group, failures listed in full.
 * Used by the traverse limit tests, where a single group holds hundreds of
 * cases and a per-case log would flood the output.
 */
function checkGroup(name, entries) {
  const bad = entries.filter((e) => !e.ok);
  if (bad.length === 0) {
    console.log(`ok  : ${name} (${entries.length} case(s))`);
    return;
  }
  for (const e of bad) {
    console.error(`FAIL: ${name}: ${e.name} — ${e.detail}`);
  }
  failed += bad.length;
}

const server = await createServer({
  logLevel: "silent",
  server: {
    port: 0,
    open: false,
  },
});
await server.listen();
const { port } = server.httpServer.address();

const browser = await puppeteer.launch({
  headless: true,
  args: [
    "--enable-unsafe-webgpu",
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
  ],
});

try {
  const page = await browser.newPage();
  page.on("console", (msg) => {
    const isFavicon = msg.location()?.url?.includes("favicon");
    if ((msg.type() === "error" || msg.type() === "warning") && !isFavicon) {
      console.error(`[browser:${msg.type()}]`, msg.text());
    }
  });
  page.on("pageerror", (err) => console.error("[pageerror]", err.message));

  await page.goto(`http://localhost:${port}/test/gpu/`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.status !== undefined,
    { timeout: 120_000 },
  );
  const status = await page.evaluate(
    () => document.documentElement.dataset.status,
  );
  if (status !== "rendered") {
    console.error("page status:", status);
    process.exitCode = 1;
  } else {
    const results = await page.evaluate(() => window.__results);
    for (const c of CASES) {
      for (const v of c.variants) {
        const key = `${c.name}: ${v.name}`;
        const rkey = `${v.firstOnly ? "first" : "all"}${v.bounds ? ` l=${v.bounds.l ?? "-"} u=${v.bounds.u ?? "-"}` : ""}${v.dir ? ` dir=${v.dir.join(",")}` : ""}`;
        const got = results?.[c.name]?.[rkey];
        check(`${key} (ran)`, got !== undefined);
        if (!got) continue;
        check(
          `${key}: ${v.roots.length} root(s)`,
          got.count === v.roots.length,
        );
        if (got.count !== v.roots.length) {
          console.error(
            `  got roots: ${got.roots.map((r) => `t=${r[0].toFixed(4)} s=${r[4]}`).join(", ")}`,
          );
          continue;
        }
        for (let i = 0; i < v.roots.length; i++) {
          const want = v.roots[i];
          const t = got.roots[i][0];
          check(
            `${key}: root[${i}] t=${want.t.toFixed(4)} (got ${t.toFixed(4)})`,
            Math.abs(t - want.t) <= want.tol,
          );
          if (want.surface !== undefined) {
            const s = got.roots[i][4];
            check(
              `${key}: root[${i}] surface=${want.surface} (got ${s})`,
              Math.abs(s - want.surface) < 0.5,
            );
          }
          if (want.mult !== undefined) {
            const m = got.roots[i][5];
            check(
              `${key}: root[${i}] mult=${want.mult} (got ${m})`,
              Math.abs(m - want.mult) < 0.5,
            );
          }
        }
      }
    }
    console.log(failed === 0 ? "\nALL PASS (GPU)" : `\n${failed} FAILED`);
    process.exitCode = failed === 0 ? 0 : 1;
  }

  // --- bisector Fn in isolation (test/gpu/bisector.html) ---
  await page.goto(`http://localhost:${port}/test/gpu/bisector.html`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.status !== undefined,
    { timeout: 120_000 },
  );
  const bstatus = await page.evaluate(
    () => document.documentElement.dataset.status,
  );
  if (bstatus !== "rendered") {
    console.error("bisector page status:", bstatus);
    process.exitCode = 1;
  } else {
    const bresults = await page.evaluate(() => window.__bisectorResults);
    for (const c of BISECTOR_CASES) {
      const got = bresults?.[c.name];
      check(`bisector: ${c.name} (ran)`, got !== undefined);
      if (got === undefined) continue;
      check(
        `bisector: ${c.name}: t=${c.want} (got ${got.toFixed(6)})`,
        Math.abs(got - c.want) <= c.tol,
      );
    }
    console.log(failed === 0 ? "\nALL PASS (GPU)" : `\n${failed} FAILED`);
    process.exitCode = failed === 0 ? 0 : 1;
  }

  // --- sign counter Fn in isolation (test/gpu/signcounter.html) ---
  await page.goto(`http://localhost:${port}/test/gpu/signcounter.html`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.status !== undefined,
    { timeout: 120_000 },
  );
  const sstatus = await page.evaluate(
    () => document.documentElement.dataset.status,
  );
  if (sstatus !== "rendered") {
    console.error("signcounter page status:", sstatus);
    process.exitCode = 1;
  } else {
    const sresults = await page.evaluate(() => window.__signCounterResults);
    for (const c of SIGNCOUNTER_CASES) {
      const got = sresults?.[c.name];
      check(`signcounter: ${c.name} (ran)`, got !== undefined);
      if (got === undefined) continue;
      check(
        `signcounter: ${c.name}: count=${c.want} (got ${got})`,
        Math.abs(got - c.want) < 0.5,
      );
    }
    console.log(failed === 0 ? "\nALL PASS (GPU)" : `\n${failed} FAILED`);
    process.exitCode = failed === 0 ? 0 : 1;
  }

  // --- heap-index helpers + interval in isolation (test/gpu/traverse.html) ---
  await page.goto(`http://localhost:${port}/test/gpu/traverse.html`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.status !== undefined,
    { timeout: 120_000 },
  );
  const tstatus = await page.evaluate(
    () => document.documentElement.dataset.status,
  );
  if (tstatus !== "rendered") {
    console.error("traverse page status:", tstatus);
    process.exitCode = 1;
  } else {
    const tres = await page.evaluate(() => window.__traverseResults);
    checkGroup(
      "traverse: gets",
      GETS_CASES.map((c) => ({
        name: c.name,
        ok: tres?.gets?.[c.name] === c.want,
        detail: `want ${c.want}, got ${tres?.gets?.[c.name]}`,
      })),
    );
    checkGroup(
      "traverse: next",
      NEXT_CASES.map((c) => ({
        name: c.name,
        ok: tres?.next?.[c.name] === c.want,
        detail: `want ${c.want}, got ${tres?.next?.[c.name]}`,
      })),
    );
    checkGroup(
      "traverse: interval",
      INTERVAL_CASES.map((c) => {
        const got = tres?.interval?.[c.name];
        const ok =
          got !== undefined &&
          Math.abs(got[0] - c.wantA) <= c.tol &&
          Math.abs(got[1] - c.wantB) <= c.tol;
        return {
          name: c.name,
          ok,
          detail: `want [${c.wantA}, ${c.wantB}], got [${got?.[0]}, ${got?.[1]}]`,
        };
      }),
    );
    console.log(failed === 0 ? "\nALL PASS (GPU)" : `\n${failed} FAILED`);
    process.exitCode = failed === 0 ? 0 : 1;
  }
} finally {
  await browser.close();
  await server.close();
}
