// "Used by" in the running app, for graph-smoke.mjs: a connection lists the pipelines that use it, in
// Settings → Connectors and in a project's Services, and a click opens the pipeline.
import assert from "node:assert/strict";
import path from "node:path";

/** Expects the project `demo`, with the pipeline `notes` using the connection `docs`. */
export async function checkUsedBy({ page, call, shots, dir }) {
  const nav = (name) => page.locator("nav.side").getByRole("button", { name: new RegExp(`(^| )${name}( |$)`) }).click();
  const shot = (name) => page.screenshot({ path: path.join(shots, `used-by-${name}.png`) });
  const box = page.getByTestId("used-by");
  const link = page.getByTestId("used-by-notes");
  const before = (await call("project.list")).find((p) => p.id === "demo");
  await call("connector.put", { config: { id: "spare", name: "Spare folder", type: "folder", config: { dir }, enabled: true } });
  await call("project.put", { config: { ...before, workspace: { connectors: ["docs", "spare"] } } });

  await nav("Settings");
  await page.getByTestId("connector-spare").click();
  await box.getByText("No pipelines use it.").waitFor();
  await page.getByTestId("connector-docs").click();
  await link.waitFor();
  assert.match(await box.innerText(), /Used by \(1\)[\s\S]*Notes to documents · Demo/);
  await shot("settings");
  await link.click();
  await page.getByText("Write the document").first().waitFor();

  await nav("Projects");
  await page.getByTestId("project-demo").click();
  await page.getByTestId("projects").getByText("Settings", { exact: true }).first().click();
  await page.getByTestId("service-spare").click();
  await box.getByText("None of this project's pipelines use it.").waitFor();
  await page.getByTestId("service-docs").click();
  await link.waitFor();
  await shot("project");
  await link.click();
  await page.getByText("Write the document").first().waitFor();

  await call("project.put", { config: before });
  await call("connector.remove", { id: "spare" });
}
