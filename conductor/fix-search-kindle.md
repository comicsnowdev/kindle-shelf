# Fix Search on Kindle Experimental Browser

## Objective
Fix an issue where the search form does not submit on the Kindle experimental web browser due to its limited support for the `<button>` tag.

## Changes
* **`templates.js`**:
  * Replace the `<button type="submit" class="search-btn">Search</button>` element with an `<input type="submit" class="search-btn" value="Search">` element in the `renderFolderView` function. This provides broader compatibility with older WebKit engines used in e-ink readers while maintaining the existing CSS styling.

## Verification
* Verify that `templates.js` correctly renders the search form using an `<input type="submit">` element.
* Start the application locally and load the folder view to ensure the search input button still renders correctly with the `search-btn` CSS class.