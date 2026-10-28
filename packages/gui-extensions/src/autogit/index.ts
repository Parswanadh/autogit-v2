import { Extension } from "../sdk"
import { AutogitProgress } from "./contract"
import en from "./i18n/en"

export default Extension.define({
  id: "autogit",
  provides: { progress: AutogitProgress },
  i18n: { en: en as any },
})
