import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import { integrationFixture } from "../tests/server/integrationFixture.js";

export async function exerciseRules(page: Page, dir: string) {
  const f = await integrationFixture(path.join(dir, "rules"));
  const save = async (value: string) => {
    await writeFile(path.join(f.root, "AGENTS.md"), "@require client=" + value);
    f.git("add", ".");
    f.git(
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "policy",
    );
  };
  await writeFile(path.join(f.root, "architecture.md"), "@require client=blue");
  await save("blue");
  Object.assign(f.env, {
    STUDIO_RULES: JSON.stringify([
      {
        root: f.root,
        sources: [{ path: "AGENTS.md" }, { path: "architecture.md" }],
      },
    ]),
  });
  let server = await f.start();
  try {
    const run = await f.launch(server.baseUrl);
    assert.equal(run.pendingInterrupt.type, "plan_approval");
    await page.goto(server.baseUrl);
    const sources = page.getByTestId("rule-sources");
    await sources.locator("summary").first().click();
    const stamp = await sources.locator("summary").first().innerText();
    assert.match(await sources.innerText(), /architecture.md/);
    await page.screenshot({ path: "dist/rules-sources.png" });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await save("red");
    await button("Approve plan").click();
    const reload = button("Reload rules");
    await reload.waitFor({ timeout: 45000 });
    const port = server.port;
    await server.close();
    server = await f.start(port);
    await page.reload();
    await reload.waitFor({ timeout: 45000 });
    assert.match(
      await page.getByRole("alert").first().innerText(),
      /AGENTS.md.*architecture.md/,
    );
    await page.screenshot({ path: "dist/rules-conflict.png" });
    await button("New task").click();
    assert.equal(await sources.count(), 0);
    await page.locator(".task-row").filter({ hasText: "Update a.ts" }).click();
    await writeFile(
      path.join(f.root, "architecture.md"),
      "@require client=green",
    );
    await save("green");
    await reload.click();
    await button("Approve plan").waitFor({ timeout: 30000 });
    assert.notEqual(
      await sources.locator("summary").first().innerText(),
      stamp,
    );
    await page.screenshot({ path: "dist/rules-refreshed.png" });
    await button("Approve plan").click();
    await button("Integrate locally").waitFor({ timeout: 60000 });
    const latest = await (
      await fetch(server.baseUrl + "/api/runs/" + run.threadId)
    ).json();
    assert.equal(latest.state.iteration, 1);
    assert(!latest.state.integration.block, latest.state.integration.block);
    assert(
      latest.state.rules.sources.every((s: { text: string }) =>
        s.text.includes("green"),
      ),
    );
    await button("Reject").click();
    await button("Resume queue").waitFor();
    await button("Resume queue").click();
    const post=(route:string,data:unknown)=>fetch(server.baseUrl+"/api/"+route,{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify(data)});
    const {threadId}=await (await post("epics/plan",{task:"Policy review",repoPath:f.root,clarificationMode:"always"})).json();
    const read=async()=> (await fetch(server.baseUrl+"/api/runs/"+threadId)).json();
    for(let i=0;i<200&&!(await read()).pendingInterrupt;i++)await page.waitForTimeout(50);
    const question=(await read()).pendingInterrupt;
    assert.equal(question.type,"clarification");
    await writeFile(path.join(f.root,"architecture.md"),"@require client=changed");
    assert.equal((await post("runs/"+threadId+"/resume",{action:"answer",questionId:question.questionId,
      revision:question.revision,text:"stale"})).status,409);
    assert.equal((await read()).pendingInterrupt.questionId,question.questionId);
  } finally {
    await server.close();
  }
}
