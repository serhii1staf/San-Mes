import React from 'react';
import { useProfileHoldStore } from '../../store/profileHoldStore';
import { ProfilePostMenu } from './ProfilePostMenu';

/**
 * Mounted once at the app root, above the navigator (app/_layout.tsx), like ChatPeekHost. Draws the
 * open hold menu of a profile item, if any, as a plain overlay over everything, the tab bar included;
 * see src/store/profileHoldStore.ts for why it is not a Modal. Renders nothing while none is open, and
 * the menu's own code is loaded the first time one opens.
 */
export function ProfileHoldHost() {
  const request = useProfileHoldStore((s) => s.request);
  if (!request) return null;
  return <ProfilePostMenu key={request.key} request={request} />;
}
