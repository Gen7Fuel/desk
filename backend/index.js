const express = require('express')
const { createApiServer } = require('./lib/http-server')
const rateLimit = require('express-rate-limit')
const { BlobServiceClient } = require('@azure/storage-blob')
const { connectToMongo } = require('./config/db')
const cipherRoutes = require('./apps/cipher/cipher.routes')
const authRoutes = require('./apps/auth/auth.routes')
const { getDeskJwtSecret } = require('./apps/auth/desk-session')
const subscriptionsRoutes = require('./apps/subscriptions/subscription.routes')
const categoryRoutes = require('./apps/subscriptions/category.routes')
const credentialCategoryRoutes = require('./apps/credentials/credentialCategory.routes')
const credentialRoutes = require('./apps/credentials/credential.routes')
const personnelRoutes = require('./apps/personnel/personnel.routes')
const resourceKindRoutes = require('./apps/access/resourceKind.routes')
const deviceKindRoutes = require('./apps/assets/deviceKind.routes')
const locationRoutes = require('./apps/assets/location.routes')
const fuelInvoicingRoutes = require('./apps/fuel-invoicing/fuel-invoicing.routes')
const roleRoutes = require('./apps/roles/role.routes')
const userRoutes = require('./apps/users/user.routes')
const sageRoutes = require('./apps/sage/sage.routes')
const cdnRoutes = require('./apps/cdn/cdn.routes')
const logRoutes = require('./apps/logs/log.routes')
const issueRoutes = require('./apps/issues/issue.routes')
const siteAssetsRoutes = require('./apps/site-assets/site-assets.routes')
const academyRoutes = require('./apps/academy/course.routes')
const employeeRoutes = require('./apps/academy/employee.routes')
const completionRoutes = require('./apps/academy/completion.routes')
const academyMediaRoutes = require('./apps/academy/media.routes')
const academyVideoRoutes = require('./apps/academy/video.routes')
const narrativeRoutes = require('./apps/narrative/narrative.routes')
const fleetCardRoutes = require('./apps/fleet-cards/fleet-card.routes')
const projectRoutes = require('./apps/projects/projects.routes')
const fleetApplicationRoutes = require('./apps/fleet-applications/fleet-application.routes')

const app = express()
const port = 5000
getDeskJwtSecret()
app.set('trust proxy', 1) // Express is behind Caddy reverse proxy
app.use(express.json({ limit: '50mb' }))

const apiRouter = express.Router()
const authLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  // One sign-in takes three requests, and the proxy in front can make staff share an address.
  max: 120, // per address per minute
  skip: req => req.method === 'GET' && req.path === '/sso/status',
  message: 'Too many requests, please try again later.'
})

apiRouter.use('/auth', authLimiter)
apiRouter.use(authRoutes)
apiRouter.use(cipherRoutes)
apiRouter.use(categoryRoutes)
apiRouter.use(subscriptionsRoutes)
apiRouter.use(credentialCategoryRoutes)
apiRouter.use(credentialRoutes)
apiRouter.use('/personnel', personnelRoutes)
apiRouter.use('/access/resource-kinds', resourceKindRoutes)
apiRouter.use('/assets/device-kinds', deviceKindRoutes)
apiRouter.use('/assets/locations', locationRoutes)
apiRouter.use(fuelInvoicingRoutes)
apiRouter.use('/roles', roleRoutes)
apiRouter.use('/users', userRoutes)
apiRouter.use('/sage/ar-links', require('./apps/sage/ar-links.routes'))
apiRouter.use('/sage', sageRoutes)
apiRouter.use('/tradogram', require('./apps/tradogram/tradogram.routes'))
apiRouter.use('/bookworks', require('./apps/bookworks/bookworks.routes'))
apiRouter.use('/pos-reports', require('./apps/pos-reports/pos-reports.routes'))
apiRouter.use(cdnRoutes)
apiRouter.use(logRoutes)
apiRouter.use(issueRoutes)
apiRouter.use(siteAssetsRoutes)
apiRouter.use('/academy', academyRoutes)
apiRouter.use('/academy', employeeRoutes)
apiRouter.use('/academy', completionRoutes)
apiRouter.use('/academy', academyMediaRoutes)
apiRouter.use('/academy', academyVideoRoutes)
apiRouter.use(narrativeRoutes)
apiRouter.use(fleetCardRoutes)
apiRouter.use(projectRoutes)
apiRouter.use(fleetApplicationRoutes)

app.use('/api', apiRouter)

app.get('/', (_, res) => {
  res.send('Hello World!')
})

// Health check — verify which version is deployed
app.get('/api/health', (_, res) => {
  res.json({ status: 'ok', started: new Date().toISOString() })
})

// Allow browsers on any origin to fetch academy HLS segments directly from Azure.
// SAS tokens in the URLs are the actual auth — CORS just lets the XHR through.
async function configureAzureCors() {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING
  if (!connectionString) return
  try {
    const client = BlobServiceClient.fromConnectionString(connectionString)
    const props = await client.getProperties()
    const existing = props.cors ?? []
    if (existing.some((r) => r.allowedOrigins === '*')) return
    await client.setProperties({
      ...props,
      cors: [
        ...existing,
        {
          allowedOrigins: '*',
          allowedMethods: 'GET,HEAD,OPTIONS',
          allowedHeaders: '*',
          exposedHeaders: 'Content-Length,Content-Type,Content-Range,Accept-Ranges',
          maxAgeInSeconds: 86400,
        },
      ],
    })
    console.log('[azure/cors] CORS rule added for blob storage')
  } catch (err) {
    console.error('[azure/cors] Failed to set CORS:', err.message)
  }
}

connectToMongo().then(() => {
  require('./apps/pos-reports/pos-reports.service').startImporter()
  configureAzureCors()
  require('./apps/fleet-applications/fleet-application.mailbox').startPoller()
  createApiServer(app).listen(port, () => {
    console.log(`API listening on port ${port}`)
  })
})
