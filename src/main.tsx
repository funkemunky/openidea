import { auxiliaryWindow } from "./platform/auxWindow";
import { initWebRuntime } from "./platform/webBridge";
import { installCommonWindowBoot } from "./windowBoot";

await initWebRuntime();
await installCommonWindowBoot();

// Auxiliary windows load only their own module graph, without the workbench.
const aux = auxiliaryWindow();

if (aux) {
  const { bootAuxiliaryWindow } = await import("./auxiliaryBoot");
  await bootAuxiliaryWindow(aux);
} else {
  const { bootWorkbenchWindow } = await import("./workbenchBoot");
  await bootWorkbenchWindow();
}
