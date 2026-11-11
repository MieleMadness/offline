# Indexing checkpoints

v0.9.1 can recover unfinished text and image indexes from the most recent saved checkpoint.

Protect the workspace with a PIN or passphrase before indexing to keep progress after app exit. Ordinary session workspaces retain checkpoints in memory. Protecting a session workspace also encrypts its current checkpoint.

## Saving and resuming

The first completed text batch or image is checkpointed immediately. Further automatic checkpoints are saved about once a minute when completed work is available. Stop indexing waits for the current native call, then saves the latest completed work. Finished indexes replace their checkpoints.

The progress display reports processed work and separately reports the last saved checkpoint. An abrupt close or immediate lock can discard work since that checkpoint, including a model call still in progress. Stop indexing before closing to retain the latest completed work.

After reopening, unlock the workspace and choose Build or resume text index. Image recovery also asks you to select the same image ZIP. Source hash, member identities, model digests, vector dimensions and progress counts are validated before reuse. A different source or changed model starts a fresh index. Completed indexes remain in the archive while a new checkpoint is built.

## Storage and privacy

Checkpoints are part of the workspace archive and use its existing owner-bound authenticated encryption. They store completed vectors and image captions with recovery metadata. Raw images and absolute ZIP paths are not persisted. The revision check prevents a stale writer from replacing a newer snapshot.

Each encrypted save commits a complete snapshot. Automatic saves are spaced to limit repeated writes; large-library write cost and storage quotas still need benchmarking. A failed save preserves the previous committed snapshot. Current-session work can be retried after the cause is resolved.

Locking invalidates pending writers immediately. A save already committing can update ciphertext metadata, but cannot restore the unlocked interface. Native model calls may finish in the trusted local Ollama process after lock.

## Verification

Local Windows acceptance spans four app runs with synthetic data. It saves a text checkpoint, locks during pending indexing, recovers after restart, tests Stop saving newer work before the next autosave, finishes text indexing, then saves and recovers an image checkpoint across another restart. Completed text search remains available after image recovery.

Synthetic tests reject source/model/record/progress mismatches, verify checkpoint copies remain independent of mutable indexing buffers, preserve the other checkpoint when clearing a finished index, and encrypt checkpoint data with owner-bound snapshots.
