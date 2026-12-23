import type IEvDbStorageSnapshotAdapter from "@eventualize/types/adapters/IEvDbStorageSnapshotAdapter";
import type IEvDbStorageStreamAdapter from "@eventualize/types/adapters/IEvDbStorageStreamAdapter";

/** One adapter that stores both events and view snapshots. */
export type SampleStorage = IEvDbStorageStreamAdapter & IEvDbStorageSnapshotAdapter;
