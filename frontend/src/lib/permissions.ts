/**
 * Decoded permission payload from our JWT.
 */
export interface PermissionPayload {
  email: string
  userId?: string
  role?: string
  permissions: Record<string, Record<string, boolean | Record<string, boolean>>>
  exp?: number
  iat?: number
}

/**
 * Decode a JWT payload without verification (verification is the backend's job).
 */
function decodeToken(token: string): PermissionPayload | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = atob(payload)
    return JSON.parse(json)
  } catch {
    return null
  }
}

/**
 * Get the decoded token from localStorage.
 */
export function getTokenPayload(): PermissionPayload | null {
  if (typeof window === 'undefined') return null
  const token = localStorage.getItem('token')
  if (!token) return null
  return decodeToken(token)
}

/**
 * Extract the Hub JWT (externalToken) embedded in the Desk JWT.
 * Used to authenticate directly with The Hub's Socket.IO and REST API.
 */
export function getExternalToken(): string | null {
  if (typeof window === 'undefined') return null
  const token = localStorage.getItem('token')
  if (!token) return null
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = atob(payload)
    const decoded = JSON.parse(json)
    return decoded.externalToken || null
  } catch {
    return null
  }
}

/**
 * Check whether the current user has a specific permission.
 * @param modulePath – dot-separated path, e.g. "assets.devices"
 * @param action – "create" | "read" | "update" | "delete"
 */
export function can(modulePath: string, action: string): boolean {
  return checkPermission(getTokenPayload()?.permissions, modulePath, action)
}

const legacyFleetPaths: Record<string, string> = {
  'fleet.fleetCards': 'hub.fleetCards',
  'fleet.fleetCustomers': 'hub.fleetCustomers',
  'fleet.fleetApplications': 'hub.fleetApplications',
  'fleet.arCustomers': 'hub.arCustomers',
  'fleet.fleetCardCompliance': 'hub.fleetCardCompliance',
  'fleet.poCardCheckLog': 'hub.fleetCardCompliance',
}

function permissionValue(
  permissions: unknown,
  modulePath: string,
  action: string,
) {
  let node = permissions
  for (const part of [...modulePath.split('.'), action]) {
    if (node === undefined) return undefined
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      return false
    }
    node = (node as Record<string, unknown>)[part]
  }
  return node
}

export function checkPermission(
  permissions: PermissionPayload['permissions'] | undefined,
  modulePath: string,
  action: string,
): boolean {
  const value = permissionValue(permissions, modulePath, action)
  if (value !== undefined) return value === true

  const legacyPath = legacyFleetPaths[modulePath]
  if (
    !legacyPath ||
    (modulePath === 'fleet.poCardCheckLog' && action !== 'read')
  ) {
    return false
  }
  return permissionValue(permissions, legacyPath, action) === true
}
