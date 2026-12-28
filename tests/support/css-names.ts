import { registerHooks } from "node:module";

// Lets a node test draw a component that has a style sheet of its own: every class is called by its name. Import this file first, then the component with import().
registerHooks({
  resolve: (specifier, context, next) => /\.css$/.test(specifier) ? { url: "nexus-css:names", shortCircuit: true } : next(specifier, context),
  load: (url, context, next) => url === "nexus-css:names" ? { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, name) => String(name) });" } : next(url, context),
});
