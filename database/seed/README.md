# Sample knowledge

The fictional documents under `documents/` contain the passages that power the browser demo. The demo bundles its sample conversations, usage statistics, and workflow runs in `frontend/lib/demo.ts`.

To test the live ingestion pipeline, create a test workspace and upload these files in Document Manager. Uploading through the application creates the same version, Storage, and job records as a real document. Demo fixtures stay outside the live database by default.
