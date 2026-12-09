/**
 * A self-contained replacement for the harness's `defineTool`.
 *
 * The plugin's host half carries ZERO runtime @deepseek-ai imports, and the
 * SDK's `defineTool` is a runtime import — so the tool definition is
 * compiled here instead. The shape is the SDK's: a name, a description, a
 * parameter spec and an output renderer.
 *
 * @module xmsme-confluence-wiki/sdk
 */

/** A parameter of a tool. */
type ParameterSpec = {
  readonly type: 'string' | 'number' | 'boolean' | 'array' | 'object'
  readonly description?: string
  readonly required?: boolean
  readonly items?: { readonly type: string }
  readonly additionalProperties?: boolean
}

/** A JSON-schema node, in the subset the SDK accepts. */
export type RawSchema = {
  type?: string
  properties?: Record<string, RawSchema>
  required?: string[]
  items?: RawSchema
  additionalProperties?: boolean
  description?: string
}

/** The options a tool definition carries. */
export interface DefineToolOptions<A extends Record<string, unknown>, V> {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, ParameterSpec>>
  readonly output: {
    readonly schema: { readonly type: 'json' }
    render(args: A, value: V): Array<{ type: 'text'; text: string }>
  }
  execute(args: A, exec: unknown): Promise<V>
}

/** A registry-ready tool definition (structure-compatible with the SDK's). */
export interface ToolDefinition<A = unknown, V = unknown> {
  readonly name: string
  readonly description: string
  readonly parameters: RawSchema
  readonly output: {
    readonly schema: RawSchema
    render(args: A, value: V): Array<{ type: 'text'; text: string }>
  }
  execute(args: A, exec: unknown): Promise<V>
}

/** Compile one parameter spec to a JSON-schema node. */
function compileParameter(spec: ParameterSpec): RawSchema {
  const node: RawSchema = { type: spec.type }
  if (spec.description !== undefined) node.description = spec.description
  if (spec.type === 'array') node.items = { type: spec.items?.type ?? 'string' }
  if (spec.type === 'object') node.additionalProperties = spec.additionalProperties ?? true
  return node
}

/** Compile the parameter map to a JSON-schema object. */
function compileParameters(parameters: Readonly<Record<string, ParameterSpec>>): RawSchema {
  const properties: Record<string, RawSchema> = {}
  const required: string[] = []
  for (const [key, spec] of Object.entries(parameters)) {
    properties[key] = compileParameter(spec)
    if (spec.required === true) required.push(key)
  }
  const schema: RawSchema = { type: 'object', properties }
  if (required.length) schema.required = required
  return schema
}

/**
 * Define a tool: compile the parameter spec, pre-validate arguments, and
 * pass through the execution.
 *
 * The argument check happens before the execution so a malformed call fails
 * with the parameter's own message instead of whatever the execution
 * happens to throw first.
 */
export function defineTool<A extends Record<string, unknown>, V>(options: DefineToolOptions<A, V>): ToolDefinition<A, V> {
  const parameters = compileParameters(options.parameters)
  const userExecute = options.execute
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      // The SDK compiles the `json` node to an annotation-only schema.
      schema: {},
      render(args, value) {
        return options.output.render(args, value)
      }
    },
    async execute(args, exec) {
      const violations = validateArguments(parameters, args)
      if (violations.length > 0) {
        throw new Error(`Error: invalid arguments: ${violations.join('; ')}`)
      }
      return userExecute(args, exec)
    }
  }
}

/** The violations of one argument value against its schema. */
function validateArguments(schema: RawSchema, value: unknown, path = 'arguments'): string[] {
  if (!schema.type) return []
  const violations: string[] = []
  if (schema.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return [`${path} must be an object`]
    }
    const record = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (record[key] === undefined) violations.push(`${path}.${key} is required`)
    }
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      if (record[key] === undefined) continue
      violations.push(...validateArguments(property, record[key], `${path}.${key}`))
    }
    return violations
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${path} must be an array`]
    return value.flatMap((entry, index) => validateArguments(schema.items ?? { type: 'string' }, entry, `${path}[${index}]`))
  }
  if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [`${path} must be a number`]
    return violations
  }
  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') return [`${path} must be a boolean`]
    return violations
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return [`${path} must be a string`]
    return violations
  }
  return violations
}
