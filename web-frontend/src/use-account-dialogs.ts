import { useRef, useState } from 'react';
import type { AccountSettingsSection } from './account-settings';

export function useAccountDialogs() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection,setSettingsInitialSection]=useState<AccountSettingsSection>('home');
  const [fundingRevision,setFundingRevision]=useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [rotatedRecoveryCode, setRotatedRecoveryCode] = useState<string | null>(null);
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  const openSettings = (section:AccountSettingsSection='home') => {
    setSettingsInitialSection(section);
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    settingsOpenerRef.current = active?.closest('.mobile-more-menu')
      ? document.querySelector<HTMLElement>('.mobile-more-button')
      : active;
    setSettingsOpen(true);
  };
  const showRotatedRecoveryCode = (code: string) => {
    // Never stack two modal focus traps. The recovery code is intentionally
    // non-dismissible, so Settings closes before it becomes the active dialog.
    setSettingsOpen(false);
    setRotatedRecoveryCode(code);
  };
  const closeRotatedRecoveryCode = () => {
    setRotatedRecoveryCode(null);
    const opener = settingsOpenerRef.current;
    window.requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus();
    });
  };
  return { settingsOpen, setSettingsOpen, settingsInitialSection, fundingRevision, setFundingRevision, editOpen, setEditOpen, rotatedRecoveryCode, openSettings, showRotatedRecoveryCode, closeRotatedRecoveryCode };
}
