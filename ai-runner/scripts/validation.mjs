// Oxc exposes the same member node for a call and a reference to a parser.
const schemaMethods = new Set([
  "safeParse",
  "safeParseAsync",
  "parse",
  "parseAsync",
  "spa",
]);
const functionNodes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const wrappers = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "ParenthesizedExpression",
]);
function unwrap(node) {
  while (wrappers.has(node?.type)) node = node.expression;
  return node;
}

function propertyName(node) {
  const name = unwrap(node.property ?? node.key);
  if (!node.computed) return name?.name ?? name?.value;
  if (name?.type === "TemplateLiteral" && name.expressions.length === 0)
    return name.quasis[0].value.cooked;
  return name?.value;
}

function bindingName(parent) {
  if (parent?.type === "VariableDeclarator") return parent.id.name;
  if (parent?.key) return propertyName(parent);
}

const validationName = /^(validate|decode|parse|verify|verified)([A-Z]|$)/;
const predicateName =
  /^(authentic|valid|is|has|same|matches|accepts|supports)([A-Z]|$)/;
const predicatePhrase =
  /(?:Matches|Authorizes)(?:[A-Z]|$)|(?:WithinScope|Available|AreValid|EvidenceComplete)$/;

function validationStep(name) {
  return (
    validationName.test(name) ||
    predicateName.test(name) ||
    predicatePhrase.test(name)
  );
}

function ownerName(node, parent, owner) {
  if (!functionNodes.has(node.type)) return owner;
  if (node.id) return node.id.name;
  const binding = bindingName(parent);
  if (binding) return binding;
  if (
    parent.type === "CallExpression" &&
    parent.callee.type === "MemberExpression" &&
    parent.callee.object.name === "z" &&
    propertyName(parent.callee) === "preprocess"
  )
    return "validate";
  // A map or transaction callback remains part of its enclosing operation.
  return owner;
}

function checkParser(method, name, report) {
  if (schemaMethods.has(method) && !validationStep(name))
    report(
      `schema validation in ${name ?? "module scope"}: move .${method} to a named validator or decoder`,
    );
}

function parserImports(program) {
  const paths = new Set();
  const parsers = new Map();
  for (const statement of program.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type"
    )
      continue;
    const source = statement.source.value;
    for (const specifier of statement.specifiers) {
      if (specifier.importKind === "type") continue;
      const name = specifier.local.name;
      if (/^(node:)?path(\/(win32|posix))?$/.test(source)) paths.add(name);
      const method = specifier.imported?.name ?? specifier.imported?.value;
      if (/^zod(\/|$)/.test(source) && schemaMethods.has(method))
        parsers.set(name, method);
    }
  }
  return { paths, parsers };
}

function standardParser(object, paths) {
  const receiver = unwrap(object);
  if (receiver?.type === "Identifier")
    return (
      ["Date", "JSON", "URL"].includes(receiver.name) ||
      paths.has(receiver.name)
    );
  if (receiver?.type !== "MemberExpression") return false;
  const namespace = unwrap(receiver.object).name;
  const name = propertyName(receiver);
  if (namespace === "globalThis") return ["Date", "JSON", "URL"].includes(name);
  return paths.has(namespace) && (name === "posix" || name === "win32");
}

export function validationInspector(program, report) {
  const { paths, parsers } = parserImports(program);
  // A TypeScript annotation does not change the owner of the expression.
  const parents = new WeakMap();
  return function inspect(node, parent, owner) {
    const context = parents.get(parent) ?? parent;
    if (wrappers.has(node.type)) parents.set(node, context);
    if (node.type === "Identifier" && parsers.has(node.name)) {
      const method = parsers.get(node.name);
      if (context.type === "CallExpression") checkParser(method, owner, report);
      else if (unwrap(context.init) === node || unwrap(context.value) === node)
        checkParser(method, bindingName(context) ?? owner, report);
    }
    if (node.type === "ObjectPattern") {
      for (const property of node.properties) {
        if (property.type !== "Property") continue;
        const method = propertyName(property);
        if (method === "parse" && standardParser(context.init, paths)) continue;
        checkParser(method, property.value.name ?? owner, report);
      }
    }
    if (node.type !== "MemberExpression")
      return ownerName(node, context, owner);
    const method = propertyName(node);
    if (method === "parse" && standardParser(node.object, paths)) return owner;
    checkParser(method, bindingName(context) ?? owner, report);
    return owner;
  };
}
