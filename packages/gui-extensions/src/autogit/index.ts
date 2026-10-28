import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { AutogitProgress } from "./contract"
import en from "./i18n/en"

export default Extension.define({
  id: "autogit",
  provides: { progress: AutogitProgress },
  stores: {
    selectedRunId: Store.session(Schema.String, "", {}),
  },
  i18n: { en },
})
