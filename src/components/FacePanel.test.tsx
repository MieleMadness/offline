import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import FacePanel from "./FacePanel";
import { FACE_MODEL_REVISION, type FaceReference } from "../face-data";

it("renders one saved person for multiple examples and explains how Forget scopes its action", () => {
  const first: FaceReference = {
    id: "fictional-example", name: "Fictional Person", sourceSha256: "a".repeat(64),
    photoSha256: "b".repeat(64), member: "fictional.png", box: [0, 0, .2, .2],
    modelRevision: FACE_MODEL_REVISION, embedding: [1, ...Array(127).fill(0)],
  };
  const html = renderToStaticMarkup(<FacePanel photos={[]} sourceToken={null}
    sourceSha256={first.sourceSha256} protectedWorkspace references={[first,
      { ...first, id: "another-example", name: "FICTIONAL PERSON", photoSha256: "c".repeat(64) }]}
    onSave={async () => {}} disabled={false}/>);
  expect(html).toContain("Fictional Person · 2 examples");
  expect(html.match(/Forget all saved face examples for /g)).toHaveLength(1);
  expect(html).toContain("Forget removes all examples for that person from this workspace.");
  expect(html).toContain("Review 2 saved examples for Fictional Person");
  expect(html.match(/aria-label="Remove example /g)).toHaveLength(2);
  expect(html.match(/aria-label="Change name for example /g)).toHaveLength(2);
  expect(html.match(/aria-label="Rename Fictional Person and all their saved examples"/g)).toHaveLength(1);
  expect(html).toContain("Scan this photo&#x27;s page to preview.");
});
