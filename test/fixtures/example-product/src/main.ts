import { serve } from "../../../../runtime/index.ts";
import { product } from "./product.ts";

serve(product, { name: "example box desk" });
