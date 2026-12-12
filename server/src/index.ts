import { app } from "./app";
import { env } from "./env";

app.listen(env.PORT, () => {
  console.log("server listening at:", env.PORT);
});
