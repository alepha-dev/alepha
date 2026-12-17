# Alepha - Core

A full-stack TypeScript framework. One schema, everywhere.

## Installation

Part of the `alepha` package. Import from `alepha`.

```bash
npm install alepha
```

## Overview

Core container of the Alepha framework.

It is responsible for managing the lifecycle of services,
handling dependency injection,
and providing a unified interface for the application.

## API Reference

### Primitives

- [`$atom`](/docs/reference-primitives-$atom) - Define an atom for state management.
- [`$computed`](/docs/reference-primitives-$computed) - Define a derived, read-only value computed from one or more atoms
- [`$context`](/docs/reference-primitives-$context) - Get Alepha instance and current service from the current context.
- [`$env`](/docs/reference-primitives-$env) - Get typed values from environment variables.
- [`$error`](/docs/reference-primitives-$error) - Declares an error: a name, and a schema for the data it carries.
- [`$hook`](/docs/reference-primitives-$hook) - Registers a new hook.
- [`$inject`](/docs/reference-primitives-$inject) - Get the instance of the specified type from the context.
- [`$mode`](/docs/reference-primitives-$mode) - Activate a selective bootstrap mode.
- [`$module`](/docs/reference-primitives-$module) - Wrap Services and Primitives into a Module.
- [`$pipeline`](/docs/reference-primitives-$pipeline) - Creates a pipeline primitive that composes middleware with a handler.
- [`$scope`](/docs/reference-primitives-$scope) - Middleware that wraps the handler in an ALS (AsyncLocalStorage) context.
- [`$store`](/docs/reference-primitives-$store) - Reads a value out of the application store from a class property.

### Providers

- [`CodecManager`](/docs/reference-providers-codecmanager) - CodecManager manages multiple codec formats and provides a unified interface
- [`Json`](/docs/reference-providers-json) - Mimics the JSON global object with stringify and parse methods.
- [`ReadRecorder`](/docs/reference-providers-readrecorder) - Records, for one request, the reads that make a page personal.
- [`RuntimeRulesProvider`](/docs/reference-providers-runtimerulesprovider) - The machinery every runtime rule plugs into: a linter for the running app.
- [`RuntimeViolationRecorder`](/docs/reference-providers-runtimeviolationrecorder) - Records every runtime rule violation, for a spec to assert on.
- [`SchemaValidator`](/docs/reference-providers-schemavalidator) - Validates + coerces a value against a zod schema.
