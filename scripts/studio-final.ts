import assert from "node:assert/strict";
import path from "node:path";
import type { Page } from "playwright";
import {
  failCandidate,
  integrationFixture,
} from "../tests/server/integrationFixture.js";
export async function exerciseFinal(page: Page, dir: string) {
  for (const failure of [false, true]) {
    const f = await integrationFixture(
      path.join(dir, failure ? "failed-test" : "review"),
      failure ? failCandidate : undefined,
    );
    let server = await f.start();
    try {
      const run = await f.launch(server.baseUrl);
      const sha = run.state.integration.sha;
      const submit = (p: Page) =>
        p.getByRole("button", { name: "Integrate locally", exact: true });
      await page.goto(server.baseUrl);
      await submit(page).waitFor();
      assert.equal(f.git("rev-parse", "HEAD"), f.base);
      if (failure) {
        assert(await submit(page).isDisabled());
        assert.match(
          await page.getByTestId("final-card").innerText(),
          /Integration failed/,
        );
        await page.screenshot({ path: "dist/failed-candidate.png" });
        await page.getByRole("button", { name: "Reject", exact: true }).click();
        await page.getByRole("button", { name: "Resume queue" }).waitFor();
        assert.equal(f.git("rev-parse", "HEAD"), f.base);
        continue;
      }
      assert.match(
        await page.getByTestId("final-card").innerText(),
        /\+const approved = 1/,
      );
      await page.screenshot({ path: "dist/final-before.png" });
      const port = server.port;
      await server.close();
      server = await f.start(port);
      await page.reload();
      const second = await page.context().newPage();
      try {
        await second.goto(server.baseUrl);
        await submit(page).waitFor();
        await submit(second).waitFor();
        assert.equal(f.git("rev-parse", "HEAD"), f.base);
        await page.screenshot({ path: "dist/final-after.png" });
        const replies = [page, second].map((p) =>
          p.waitForResponse(
            (r) =>
              r.url().endsWith("/resume") && r.request().method() === "POST",
          ),
        );
        await Promise.all([submit(page).click(), submit(second).click()]);
        assert.deepEqual(
          (await Promise.all(replies)).map((r) => r.status()).sort(),
          [202, 409],
        );
        await page
          .getByText(/Integrated locally/)
          .first()
          .waitFor({ timeout: 30000 });
        assert.equal(f.git("rev-parse", "HEAD"), sha);
        assert.equal(f.git("rev-list", "--count", "HEAD"), "2");
        console.log(
          "Final approval",
          run.threadId,
          "base",
          f.base,
          "integrated",
          sha,
        );
        await page.screenshot({ path: "dist/integrated.png" });
      } finally {
        await second.close();
      }
    } finally {
      await server.close();
    }
  }
}
