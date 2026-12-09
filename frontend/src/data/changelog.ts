export interface ChangelogEntry {
  type: 'feature' | 'fix' | 'improvement';
  titleKey: string;
}

export interface VersionEntry {
  version: string;
  date: string;
  entries: ChangelogEntry[];
}

export const changelog: VersionEntry[] = [
  {
    version: '1.16.4',
    date: '2026-12-09',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.newItemsStayDuringSync' },
      { type: 'improvement', titleKey: 'whatsNew.entries.firstNoteSyncsSooner' },
    ],
  },
  {
    version: '1.16.3',
    date: '2026-12-09',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.firstNoteSyncs' },
    ],
  },
  {
    version: '1.16.2',
    date: '2026-12-09',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.vaultNoTooManyRequests' },
    ],
  },
  {
    version: '1.16.1',
    date: '2026-12-09',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.securityLibrariesAndChatChecks' },
      { type: 'fix', titleKey: 'whatsNew.entries.noSignOutOnServerError' },
      { type: 'improvement', titleKey: 'whatsNew.entries.passwordChangeClosesChat' },
      { type: 'fix', titleKey: 'whatsNew.entries.restoreWarnsNoteOpenElsewhere' },
      { type: 'improvement', titleKey: 'whatsNew.entries.chatMessageLimit' },
    ],
  },
  {
    version: '1.16.0',
    date: '2026-11-26',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.vaultReset' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultDialogsAccessible' },
    ],
  },
  {
    version: '1.15.1',
    date: '2026-11-26',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultNewRecoveryKey' },
      { type: 'feature', titleKey: 'whatsNew.entries.vaultRecoveryAdminNotify' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultKitSheetNoDeadEnd' },
    ],
  },
  {
    version: '1.15.0',
    date: '2026-11-25',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.vaultPinRecovery' },
      { type: 'feature', titleKey: 'whatsNew.entries.vaultKeyRotation' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultSaveOnClose' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultOtherDevicesOnlineUnlock' },
    ],
  },
  {
    version: '1.14.0',
    date: '2026-10-28',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.vaultE2EE' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultMobileExperience' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultOfflineReliability' },
      { type: 'fix', titleKey: 'whatsNew.entries.reminderLocalTime' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultMigrationGuidance' },
    ],
  },
  {
    version: '1.13.3',
    date: '2026-10-02',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.liveNoteKeepsOfflineSave' },
      { type: 'fix', titleKey: 'whatsNew.entries.noDuplicatedParagraphs' },
      { type: 'fix', titleKey: 'whatsNew.entries.editorWaitsForSync' },
      { type: 'fix', titleKey: 'whatsNew.entries.syncQueueInOrder' },
      { type: 'fix', titleKey: 'whatsNew.entries.restoreLiveNoteMessage' },
    ],
  },
  {
    version: '1.13.2',
    date: '2026-10-01',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.restoreLiveNote' },
      { type: 'fix', titleKey: 'whatsNew.entries.restoreArchivesCollabEdits' },
      { type: 'fix', titleKey: 'whatsNew.entries.restoreVaultConflict' },
    ],
  },
  {
    version: '1.13.1',
    date: '2026-10-01',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.uploadErrorReason' },
      { type: 'fix', titleKey: 'whatsNew.entries.attachmentsSidebarLive' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultSmooth' },
    ],
  },
  {
    version: '1.13.0',
    date: '2026-10-01',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.loginRateLimitReliable' },
      { type: 'fix', titleKey: 'whatsNew.entries.noteIdConflictSafe' },
      { type: 'improvement', titleKey: 'whatsNew.entries.vaultServerFoundations' },
    ],
  },
  {
    version: '1.12.2',
    date: '2026-09-30',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.vaultNoOverwriteSecondDevice' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultNotesPrivate' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultResetHonest' },
    ],
  },
  {
    version: '1.12.1',
    date: '2026-09-30',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.chatFilesLive' },
      { type: 'fix', titleKey: 'whatsNew.entries.chatRejectedFileNoMessage' },
      { type: 'improvement', titleKey: 'whatsNew.entries.chatSingleTick' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanDragAnywhere' },
    ],
  },
  {
    version: '1.12.0',
    date: '2026-09-30',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanFiltersPersisted' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanAccessibility' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanFasterSync' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanRealtimeRefresh' },
      { type: 'fix', titleKey: 'whatsNew.entries.latestMessagesFirst' },
      { type: 'fix', titleKey: 'whatsNew.entries.noteMoveSync' },
      { type: 'fix', titleKey: 'whatsNew.entries.friendsListCache' },
      { type: 'fix', titleKey: 'whatsNew.entries.permissionChecks' },
    ],
  },
  {
    version: '1.11.2',
    date: '2026-09-02',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.linkedListWriteAccess' },
    ],
  },
  {
    version: '1.11.1',
    date: '2026-09-02',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.chatMessageVisibility' },
      { type: 'fix', titleKey: 'whatsNew.entries.friendsListRefresh' },
      { type: 'fix', titleKey: 'whatsNew.entries.collabSessionToken' },
      { type: 'fix', titleKey: 'whatsNew.entries.revokeToastClarity' },
      { type: 'fix', titleKey: 'whatsNew.entries.declinedShareListing' },
    ],
  },
  {
    version: '1.11.0',
    date: '2026-09-02',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.declinedShareAccess' },
      { type: 'fix', titleKey: 'whatsNew.entries.revokeClosesAccess' },
      { type: 'fix', titleKey: 'whatsNew.entries.linkedNoteTitlePrivacy' },
      { type: 'improvement', titleKey: 'whatsNew.entries.inAppNotifications' },
      { type: 'improvement', titleKey: 'whatsNew.entries.boardAccessFeedback' },
    ],
  },
  {
    version: '1.10.5',
    date: '2026-08-24',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanTransformLimits' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanTransformNewBoard' },
    ],
  },
  {
    version: '1.10.4',
    date: '2026-08-23',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanFieldLimits' },
      { type: 'fix', titleKey: 'whatsNew.entries.syncValidationSurfacing' },
    ],
  },
  {
    version: '1.10.3',
    date: '2026-06-18',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanContextDelete' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanSyncReliability' },
    ],
  },
  {
    version: '1.10.2',
    date: '2026-06-17',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanDeleteShared' },
      { type: 'fix', titleKey: 'whatsNew.entries.readOnlyBoardActions' },
      { type: 'fix', titleKey: 'whatsNew.entries.syncFailureToast' },
    ],
  },
  {
    version: '1.10.1',
    date: '2026-06-11',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.syncRetryKick' },
      { type: 'fix', titleKey: 'whatsNew.entries.sharedSaveToast' },
    ],
  },
  {
    version: '1.10.0',
    date: '2026-06-11',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.noteVersionHistory' },
      { type: 'feature', titleKey: 'whatsNew.entries.syncStatusBanner' },
      { type: 'improvement', titleKey: 'whatsNew.entries.dataLossGuards' },
      { type: 'fix', titleKey: 'whatsNew.entries.collabTableAttrs' },
      { type: 'fix', titleKey: 'whatsNew.entries.registerSmtpFix' },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-03-27',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.chatSystem' },
      { type: 'feature', titleKey: 'whatsNew.entries.chatEmoji' },
      { type: 'feature', titleKey: 'whatsNew.entries.chatFileSharing' },
      { type: 'feature', titleKey: 'whatsNew.entries.friendSystem' },
      { type: 'feature', titleKey: 'whatsNew.entries.adminAnnouncements' },
      { type: 'feature', titleKey: 'whatsNew.entries.networkIndicator' },
      { type: 'improvement', titleKey: 'whatsNew.entries.platformHardening' },
    ],
  },
  {
    version: '1.8.1',
    date: '2026-03-09',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanBulkArchive' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanCardMoveFix' },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-03-06',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanContextMenu' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanMarqueeSelection' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanBulkMove' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanDuplicateCard' },
      { type: 'feature', titleKey: 'whatsNew.entries.systemHealthTab' },
      { type: 'feature', titleKey: 'whatsNew.entries.requestMetrics' },
      { type: 'feature', titleKey: 'whatsNew.entries.auditExpansion' },
      { type: 'feature', titleKey: 'whatsNew.entries.auditTabEnhanced' },
      { type: 'improvement', titleKey: 'whatsNew.entries.adminRefactor' },
      { type: 'improvement', titleKey: 'whatsNew.entries.healthCheckExpanded' },
      { type: 'fix', titleKey: 'whatsNew.entries.sharedNoteContentFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.sharedNoteTitleFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanThreeDotMenuFix' },
    ],
  },
  {
    version: '1.7.4',
    date: '2026-03-04',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.sharedNoteTags' },
      { type: 'feature', titleKey: 'whatsNew.entries.sharedNoteNotebooks' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanOfflineFirst' },
      { type: 'improvement', titleKey: 'whatsNew.entries.encryptedBlockPBKDF2' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanColumnI18nDefault' },
      { type: 'improvement', titleKey: 'whatsNew.entries.performanceIndexes' },
      { type: 'improvement', titleKey: 'whatsNew.entries.perRouteRateLimits' },
      { type: 'improvement', titleKey: 'whatsNew.entries.lazyLoadPages' },
      { type: 'improvement', titleKey: 'whatsNew.entries.reactMemoListItems' },
      { type: 'improvement', titleKey: 'whatsNew.entries.bundleSplitting' },
      { type: 'fix', titleKey: 'whatsNew.entries.ctrlClickLinks' },
      { type: 'fix', titleKey: 'whatsNew.entries.shareBoardModalOverflow' },
    ],
  },
  {
    version: '1.7.3',
    date: '2026-03-02',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.pushNotificationI18n' },
      { type: 'fix', titleKey: 'whatsNew.entries.emailNotificationI18n' },
      { type: 'fix', titleKey: 'whatsNew.entries.missingNotificationKeys' },
      { type: 'improvement', titleKey: 'whatsNew.entries.brandedReadme' },
    ],
  },
  {
    version: '1.7.2',
    date: '2026-02-28',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanCompletionColumn' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanCardArchiving' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListKanbanLinking' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskTextOverflowModal' },
      { type: 'feature', titleKey: 'whatsNew.entries.pendingInvitationsSharing' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanMobileSwipe' },
      { type: 'improvement', titleKey: 'whatsNew.entries.pwaIconQuality' },
      { type: 'fix', titleKey: 'whatsNew.entries.completedCardDueDateFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.mobileSharingModalWidth' },
      { type: 'fix', titleKey: 'whatsNew.entries.mobileEntityButtonsFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.taskListKanbanLinkFix' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanBoardCardSize' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanMobileCardMove' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListExistingBoardLink' },
      { type: 'improvement', titleKey: 'whatsNew.entries.taskItemLongPressModal' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanAutoCompleteColumn' },
    ],
  },
  {
    version: '1.7.1',
    date: '2026-02-28',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.visualRedesign' },
      { type: 'improvement', titleKey: 'whatsNew.entries.geistFont' },
      { type: 'improvement', titleKey: 'whatsNew.entries.slateDarkMode' },
      { type: 'fix', titleKey: 'whatsNew.entries.pushNotificationFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.settingsToggleFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.sharingPersistenceFix' },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-02-27',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanOfflineSync' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanGroupSharing' },
      { type: 'feature', titleKey: 'whatsNew.entries.vaultPBKDF2' },
      { type: 'feature', titleKey: 'whatsNew.entries.backendUnitTests' },
      { type: 'improvement', titleKey: 'whatsNew.entries.backendTypeSafety' },
      { type: 'improvement', titleKey: 'whatsNew.entries.perRouteRateLimiting' },
      { type: 'improvement', titleKey: 'whatsNew.entries.frontendLintCleanup' },
      { type: 'improvement', titleKey: 'whatsNew.entries.dbIndexes' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanColumnI18n' },
      { type: 'fix', titleKey: 'whatsNew.entries.avatarPropagation' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanCardDetailUX' },
      { type: 'improvement', titleKey: 'whatsNew.entries.priorityIcons' },
    ],
  },
  {
    version: '1.6.9',
    date: '2026-02-27',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanPriority' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanCommentNotifications' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanMoveNotifications' },
      { type: 'feature', titleKey: 'whatsNew.entries.emailNotificationPreference' },
      { type: 'fix', titleKey: 'whatsNew.entries.italianTimeAgoFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanCommentCountFix' },
    ],
  },
  {
    version: '1.6.8',
    date: '2026-02-27',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.sidebarCollapse' },
      { type: 'feature', titleKey: 'whatsNew.entries.collapseAll' },
      { type: 'feature', titleKey: 'whatsNew.entries.responsiveToolbar' },
      { type: 'fix', titleKey: 'whatsNew.entries.editorOverflowFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.lineHeightValidation' },
      { type: 'improvement', titleKey: 'whatsNew.entries.mobileCloseButton' },
      { type: 'improvement', titleKey: 'whatsNew.entries.settingsImportAlignment' },
    ],
  },
  {
    version: '1.6.7',
    date: '2026-02-26',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.sharingIndicators' },
      { type: 'feature', titleKey: 'whatsNew.entries.sharedUsersModal' },
      { type: 'feature', titleKey: 'whatsNew.entries.groupMemberVisibility' },
      { type: 'improvement', titleKey: 'whatsNew.entries.sidebarStyleAlignment' },
    ],
  },
  {
    version: '1.6.6',
    date: '2026-02-26',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanColumnDnD' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListToKanbanModal' },
      { type: 'feature', titleKey: 'whatsNew.entries.notebookRenameSidebar' },
      { type: 'feature', titleKey: 'whatsNew.entries.collapsibleNoteList' },
      { type: 'fix', titleKey: 'whatsNew.entries.notebookMoveFix' },
      { type: 'improvement', titleKey: 'whatsNew.entries.removedHomeItem' },
    ],
  },
  {
    version: '1.6.5',
    date: '2026-02-26',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.sharingEmailFix' },
      { type: 'feature', titleKey: 'whatsNew.entries.sentInvitationsPanel' },
      { type: 'feature', titleKey: 'whatsNew.entries.smartMerge' },
    ],
  },
  {
    version: '1.6.4',
    date: '2026-02-25',
    entries: [
      { type: 'fix', titleKey: 'whatsNew.entries.conversionNavigation' },
      { type: 'fix', titleKey: 'whatsNew.entries.notebookSelectorDisabled' },
      { type: 'fix', titleKey: 'whatsNew.entries.taskListDeleteError' },
      { type: 'improvement', titleKey: 'whatsNew.entries.kanbanReminderAutoComplete' },
      { type: 'improvement', titleKey: 'whatsNew.entries.taskReminderAutoComplete' },
    ],
  },
  {
    version: '1.6.3',
    date: '2026-02-25',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.taskListKeepOrRemove' },
      { type: 'improvement', titleKey: 'whatsNew.entries.notificationSmartLinks' },
    ],
  },
  {
    version: '1.6.2',
    date: '2026-02-25',
    entries: [
      { type: 'improvement', titleKey: 'whatsNew.entries.autoNavigateKanban' },
      { type: 'improvement', titleKey: 'whatsNew.entries.autoNavigateTasks' },
    ],
  },
  {
    version: '1.6.1',
    date: '2026-02-25',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.boardNoteLink' },
      { type: 'feature', titleKey: 'whatsNew.entries.boardAvatar' },
      { type: 'fix', titleKey: 'whatsNew.entries.groupSharingMembers' },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-02-24',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.onenoteImport' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanFilters' },
      { type: 'feature', titleKey: 'whatsNew.entries.ganttExport' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanReminders' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanHooksFix' },
      { type: 'fix', titleKey: 'whatsNew.entries.kanbanLocaleFix' },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-02-23',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanBoards' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanCoverImages' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanPresence' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanChat' },
      { type: 'feature', titleKey: 'whatsNew.entries.kanbanSharing' },
      { type: 'improvement', titleKey: 'whatsNew.entries.notificationLinks' },
      { type: 'improvement', titleKey: 'whatsNew.entries.chatTieredNotifications' },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-02-23',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.taskLists' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListSharing' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListNotifications' },
      { type: 'feature', titleKey: 'whatsNew.entries.taskListDragDrop' },
      { type: 'improvement', titleKey: 'whatsNew.entries.remindersRename' },
    ],
  },
  {
    version: '1.2.0',
    date: '2026-02-22',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.editorStatusBar' },
      { type: 'feature', titleKey: 'whatsNew.entries.notebookPickerNewNote' },
      { type: 'fix', titleKey: 'whatsNew.entries.vaultPermanentDelete' },
      { type: 'fix', titleKey: 'whatsNew.entries.attachmentRaceCondition' },
      { type: 'improvement', titleKey: 'whatsNew.entries.lineHeightRefinement' },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-02-20',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.notificationSound' },
      { type: 'feature', titleKey: 'whatsNew.entries.pushNotifications' },
      { type: 'feature', titleKey: 'whatsNew.entries.listAutoFormat' },
      { type: 'feature', titleKey: 'whatsNew.entries.inlineImages' },
      { type: 'feature', titleKey: 'whatsNew.entries.pasteControl' },
      { type: 'feature', titleKey: 'whatsNew.entries.scrollToEdit' },
      { type: 'feature', titleKey: 'whatsNew.entries.whatsNew' },
      { type: 'feature', titleKey: 'whatsNew.entries.sorting' },
      { type: 'feature', titleKey: 'whatsNew.entries.vaultTags' },
      { type: 'feature', titleKey: 'whatsNew.entries.credentials' },
      { type: 'improvement', titleKey: 'whatsNew.entries.notebookPicker' },
      { type: 'improvement', titleKey: 'whatsNew.entries.projectCleanup' },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-02-19',
    entries: [
      { type: 'feature', titleKey: 'whatsNew.entries.initialRelease' },
    ],
  },
];

// Read version from package.json (single source of truth)
import packageJson from '../../package.json';
export const CURRENT_VERSION = packageJson.version;
