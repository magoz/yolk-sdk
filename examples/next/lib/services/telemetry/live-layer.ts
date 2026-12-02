import * as NodeSdk from '@effect/opentelemetry/NodeSdk'
import { BatchLogRecordProcessor, ConsoleLogRecordExporter } from '@opentelemetry/sdk-logs'

// Note: Uses process.env because NodeSdk.layer() requires a synchronous callback
// This is an acceptable exception for infrastructure-level code
export const TelemetryLayer = NodeSdk.layer(() => {
  const serviceName = process.env.APP_NAME

  if (!serviceName) throw new Error('APP_NAME not found')

  const environment = process.env.NODE_ENV || 'development'
  const serviceVersion = process.env.npm_package_version || '1.0.0'

  return {
    resource: {
      serviceName,
      serviceVersion,
      attributes: {
        'deployment.environment': environment
      }
    },

    // Logs go to console.
    logRecordProcessor: new BatchLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() }),

    // Shutdown timeout for serverless
    shutdownTimeout: '5 seconds'
  }
})
