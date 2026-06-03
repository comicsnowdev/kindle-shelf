# Plan: Group Books by Base Filename

## Objective
Modify the application to group multiple file formats of the same book (e.g., `.epub` and `.mobi` versions of the same title) into a single unified entry on the E-Ink interface, displaying all available download formats together.

## Key Files & Context
- `server.js`: Handles database queries, slicing/pagination, and passing the list of books to the templating engine.
- `templates.js`: Renders the UI for folder views and search results.

## Implementation Steps

1. **Add Grouping Logic in `server.js`:**
   - Create a helper function `groupBooks(books)` that iterates over the `books` array retrieved from the database.
   - For each book, extract the base filename by removing the file extension (e.g., using `book.fileName.replace(/\.[^/.]+$/, "")`).
   - Group the books using this base filename as the key.
   - For each group, create a unified entry containing:
     - The shared `title`, `author`, and `coverPath` (take these from the first book in the group, optionally prioritizing formats like EPUB which have better metadata extraction).
     - The `parentDir` (to support displaying the location in search results).
     - An array of `formats`, where each element represents a specific file format and contains the necessary details for downloading (`id`, `fileExtension`, `fileSize`, etc.).
   - **Format Sorting:** Sort the `formats` array within each group. Prioritize `.azw3` first, then `.mobi`, followed by the rest.
   - This grouping MUST happen *before* the pagination slicing in the `/browse/:subdir(*)?` and `/search` routes.

2. **Update Pagination in `server.js`:**
   - Call `groupBooks(books)` immediately after querying the database to transform the raw `books` array into a `groupedBooks` array.
   - Apply the pagination slicing (`limit`, `totalPages`, `slice`) to the `groupedBooks` array instead of the raw `books` array. This ensures the pagination logic correctly counts and displays groups of books.

3. **Update UI Rendering in `templates.js`:**
   - Modify the `book-card` HTML generation inside `renderFolderView` and `renderSearchView` to iterate over the sorted `formats` array of each grouped item.
   - The card will display the shared cover, title, and author once.
   - Replace the single format badge and download button with a loop that generates a format block/badge and a download link for every format available in the `formats` array.
   - **Kindle Compatibility Constraints:** When looping through the formats:
     - If the format is `.azw3` or `.mobi` (or `.prc`, `.azw` as historically supported), render an active "📥 Download" button.
     - For all other formats (e.g., `.epub`, `.pdf`, `.cbz`), render the "⚠️ Not compatible with Kindle" badge instead of a download link.

## Verification & Testing
- Start the server and navigate to a folder with multiple formats of the same book.
- Verify that only one card is shown for the grouped book.
- Verify that the card displays multiple download links/badges corresponding to all available formats.
- Check that pagination calculates correctly based on the number of book groups, rather than individual files.
- Perform a search that matches the grouped book and verify the correct grouped display appears in the search results.