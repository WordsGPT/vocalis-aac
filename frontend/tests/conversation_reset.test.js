import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('CommunicationBoard includes new conversation reset button in conversation controls', () => {
  const jsxPath = path.resolve('src/components/CommunicationBoard.jsx');
  const content = fs.readFileSync(jsxPath, 'utf8');
  const uiMsg = fs.readFileSync(path.resolve('src/i18n/uiMessages.js'), 'utf8');

  assert.ok(content.includes('id="conversation-reset"'), 'Must include #conversation-reset button');
  assert.ok(content.includes('aria-label=') && uiMsg.includes('Nueva conversación'), 'Must have accessible label for new conversation');
  assert.ok(content.includes('MessageSquarePlus'), 'Must differentiate #conversation-reset visually from History icon');
  assert.ok(content.includes('window.confirm'), 'Must confirm before resetting when active messages exist');
  assert.ok(content.includes('handleResetConversation'), 'Must wire handleResetConversation handler');
  assert.ok(content.includes('onResetConversation={handleResetConversation}'), 'Must pass onResetConversation to ConversationSidebar');
});

test('ConversationSidebar includes reset conversation button in sidebar header', () => {
  const sidebarPath = path.resolve('src/components/ConversationSidebar.jsx');
  const content = fs.readFileSync(sidebarPath, 'utf8');
  const uiMsg = fs.readFileSync(path.resolve('src/i18n/uiMessages.js'), 'utf8');

  assert.ok(content.includes('id="conversation-sidebar-reset"'), 'Must include #conversation-sidebar-reset button');
  assert.ok(content.includes('aria-label=') && uiMsg.includes("'sidebar.resetAria': 'Nueva conversación'"), 'Sidebar reset uses the same "Nueva conversación" wording as the controls');
  assert.ok(content.includes('onClick={onResetConversation}'), 'Must trigger onResetConversation');
});

test('App.jsx archives previous conversation into vocalis_saved_conversations and allows revisiting and managing storage', () => {
  const appPath = path.resolve('src/App.jsx');
  const content = fs.readFileSync(appPath, 'utf8');

  assert.ok(content.includes("localStorage.getItem('vocalis_saved_conversations')"), 'Must load saved conversations from localStorage');
  assert.ok(content.includes("localStorage.setItem('vocalis_saved_conversations'"), 'Must persist saved conversations to localStorage');
  assert.ok(content.includes('archiveCurrentConversation'), 'Must archive current conversation when starting a new one');
  assert.ok(content.includes('handleStartNewConversation'), 'Must define handleStartNewConversation');
  assert.ok(content.includes('handleLoadConversation'), 'Must define handleLoadConversation to revisit saved conversations');
  assert.ok(content.includes('handleDeleteSavedConversation'), 'Must define handleDeleteSavedConversation');
  assert.ok(content.includes('handleClearSavedConversations'), 'Must define handleClearSavedConversations');
  assert.ok(content.includes('clearSuggestions()'), 'Must clear suggestions');
  assert.ok(content.includes('setConversationTopics([])'), 'Must clear conversation topics');
  assert.ok(content.includes('setActiveTopic(null)'), 'Must clear active topic');
  assert.ok(content.includes('setSpeakMode(false)'), 'Must reset speakMode');
  assert.ok(content.includes('setHistory([])'), 'Must clear history state');
  assert.ok(content.includes('stt.resetConversation()'), 'Must reset STT conversation session');
  assert.ok(content.includes("localStorage.removeItem('vocalis_history')"), 'Must clear vocalis_history from localStorage');
});

test('CommunicationBoard and ConversationSidebar render saved conversations and storage management controls', () => {
  const boardContent = fs.readFileSync(path.resolve('src/components/CommunicationBoard.jsx'), 'utf8');
  const sidebarContent = fs.readFileSync(path.resolve('src/components/ConversationSidebar.jsx'), 'utf8');

  assert.ok(boardContent.includes('id="saved-conversations-panel"'), 'Must render saved conversations panel in history view');
  assert.ok(boardContent.includes('id="clear-saved-conversations-btn"'), 'Must render clear storage button in history view');
  assert.ok(boardContent.includes('onLoadConversation(conv.id)'), 'Must allow loading a saved conversation from history view');
  assert.ok(boardContent.includes('onDeleteSavedConversation(conv.id)'), 'Must allow deleting a saved conversation from history view');
  assert.ok(sidebarContent.includes('aac-chat-saved-drawer'), 'Must render saved conversations drawer in sidebar');
  assert.ok(sidebarContent.includes('onLoadConversation?.(conv.id)'), 'Must allow loading a saved conversation from sidebar');
  assert.ok(sidebarContent.includes('onDeleteSavedConversation(conv.id)'), 'Must allow deleting a saved conversation from sidebar');
});
