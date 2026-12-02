const { escapeHtml } = require('./src/htmlUtils');
const { renderFolderView, renderSearchView } = require('./src/views/userViews');
const { renderAdminView } = require('./src/views/adminView');

module.exports = {
  renderFolderView,
  renderSearchView,
  renderAdminView,
  escapeHtml
};
